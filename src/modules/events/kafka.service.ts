import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  Kafka,
  Partitioners,
  type KafkaConfig,
  type EachMessagePayload,
} from 'kafkajs';

export type KafkaConnectionState = 'disconnected' | 'connecting' | 'connected';

export type KafkaEventEnvelope<T = unknown> = {
  eventId: string;
  type: string;
  version: number;
  occurredAt: string;
  correlationId: string;
  payload: T;
};

export type KafkaServiceConfig = {
  brokers: string[];
  clientId: string;
  groupId: string;
  processingTopic: string;
  deadLetterTopic: string;
  enabled?: boolean;
};

export type KafkaRuntime = {
  admin: {
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    createTopics(options: {
      topics: Array<{ topic: string }>;
    }): Promise<boolean>;
  };
  producer: {
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    send(options: {
      topic: string;
      messages: Array<{ key?: string; value: string }>;
    }): Promise<unknown>;
  };
  consumer: {
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    subscribe(options: {
      topic: string;
      fromBeginning?: boolean;
    }): Promise<void>;
    run(options: {
      eachMessage(payload: EachMessagePayload): Promise<void>;
    }): Promise<void>;
  };
};

export type KafkaRuntimeFactory = (
  config: KafkaConfig,
  groupId: string,
) => KafkaRuntime;

const createKafkaRuntime: KafkaRuntimeFactory = (config, groupId) => {
  const kafka = new Kafka(config);
  return {
    admin: kafka.admin(),
    producer: kafka.producer({
      createPartitioner: Partitioners.LegacyPartitioner,
    }),
    consumer: kafka.consumer({ groupId }),
  };
};

@Injectable()
export class KafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaService.name);
  private readonly runtime: KafkaRuntime;
  private connectionState: KafkaConnectionState = 'disconnected';
  private connectionAttempt?: Promise<void>;
  private readonly subscribers = new Set<
    (event: KafkaEventEnvelope) => Promise<void> | void
  >();

  constructor(
    private readonly config: KafkaServiceConfig,
    runtimeFactory: KafkaRuntimeFactory = createKafkaRuntime,
  ) {
    this.runtime = runtimeFactory(
      {
        clientId: config.clientId,
        brokers: config.brokers,
        retry: { retries: 5 },
      },
      config.groupId,
    );
  }

  // Hook do NestJS: inicia conexões e consumo ao subir o módulo; indisponibilidade não impede a API.
  async onModuleInit(): Promise<void> {
    if (this.config.enabled === false) {
      return;
    }

    try {
      await this.connect();
    } catch (error) {
      this.logger.error(
        `Kafka unavailable during startup; publishing and consuming are disabled: ${this.errorMessage(error)}`,
      );
    }
  }

  // Hook do NestJS para liberar produtor e consumidor durante o encerramento.
  async onModuleDestroy(): Promise<void> {
    if (this.config.enabled === false) {
      return;
    }
    await this.disconnect();
  }

  // Compartilha uma tentativa concorrente de conexão para não abrir vários runtimes em paralelo.
  connect(): Promise<void> {
    if (this.connectionState === 'connected') {
      return Promise.resolve();
    }
    if (this.connectionAttempt) {
      return this.connectionAttempt;
    }

    this.connectionState = 'connecting';
    this.connectionAttempt = this.connectRuntime().finally(() => {
      this.connectionAttempt = undefined;
    });
    return this.connectionAttempt;
  }

  private async connectRuntime(): Promise<void> {
    try {
      await this.runtime.admin.connect();
      try {
        await this.runtime.admin.createTopics({
          topics: [
            { topic: this.config.processingTopic },
            { topic: this.config.deadLetterTopic },
          ],
        });
      } finally {
        await this.runtime.admin.disconnect();
      }

      await this.runtime.producer.connect();
      await this.runtime.consumer.connect();
      await this.runtime.consumer.subscribe({
        topic: this.config.processingTopic,
        fromBeginning: true,
      });
      await this.runtime.consumer.run({
        eachMessage: (payload) => this.handleMessage(payload),
      });
      this.connectionState = 'connected';
      this.logger.log(
        `Connected to Kafka brokers: ${this.config.brokers.join(', ')}`,
      );
    } catch (error) {
      this.connectionState = 'disconnected';
      await this.disconnect();
      throw error;
    }
  }

  // Desconecta os clientes KafkaJS e atualiza o estado local da conexão.
  async disconnect(): Promise<void> {
    await Promise.allSettled([
      this.runtime.consumer.disconnect(),
      this.runtime.producer.disconnect(),
    ]);
    this.connectionState = 'disconnected';
  }

  getConnectionState(): KafkaConnectionState {
    return this.connectionState;
  }

  // Registra callback de consumo; KafkaJS o invoca para cada mensagem recebida.
  subscribe(
    handler: (event: KafkaEventEnvelope) => Promise<void> | void,
  ): void {
    this.subscribers.add(handler);
  }

  // Publica o envelope serializado; a chave Kafka mantém eventos correlacionados na mesma partição.
  async publish<T>(
    topic: string,
    event: KafkaEventEnvelope<T>,
    key = event.eventId,
  ): Promise<KafkaEventEnvelope<T>> {
    if (this.connectionState !== 'connected') {
      if (this.config.enabled !== false) {
        await this.connect();
      }
    }
    if (this.connectionState !== 'connected') {
      throw new Error('Kafka client is not connected');
    }

    await this.runtime.producer.send({
      topic,
      messages: [{ key, value: JSON.stringify(event) }],
    });
    return event;
  }

  // Usa o tópico de processamento configurado para publicar um evento.
  async publishProcessingEvent<T>(
    event: KafkaEventEnvelope<T>,
    key?: string,
  ): Promise<KafkaEventEnvelope<T>> {
    return this.publish(this.config.processingTopic, event, key);
  }

  // Copia o envelope original para a fila de mensagens inválidas ou não processáveis.
  async publishDeadLetter<T>(
    event: KafkaEventEnvelope<T>,
    failure: { code: string; message: string; occurredAt: string },
  ): Promise<void> {
    await this.publish(this.config.deadLetterTopic, {
      ...event,
      type: `${event.type}.dead-letter`,
      payload: { originalPayload: event.payload, failure },
    });
  }

  // Callback `eachMessage` do KafkaJS: valida o envelope e o distribui aos assinantes.
  private async handleMessage({
    message,
    heartbeat,
  }: EachMessagePayload): Promise<void> {
    let event: KafkaEventEnvelope;
    try {
      if (!message.value) {
        throw new Error('Kafka message has an empty value');
      }
      event = JSON.parse(message.value.toString()) as KafkaEventEnvelope;
      if (!event.eventId || !event.type || !event.correlationId) {
        throw new Error('Kafka event envelope is missing required fields');
      }
    } catch (error) {
      await this.publishRawDeadLetter(message.value?.toString() ?? '', error);
      return;
    }

    if (this.subscribers.size === 0) {
      await this.publishDeadLetter(event, {
        code: 'NO_EVENT_HANDLER_REGISTERED',
        message: 'No processing handler is registered for this Kafka consumer.',
        occurredAt: new Date().toISOString(),
      });
      return;
    }

    const timer = setInterval(() => {
      void heartbeat().catch((error: unknown) => {
        this.logger.warn(`Kafka heartbeat failed: ${this.errorMessage(error)}`);
      });
    }, 3_000);
    try {
      for (const subscriber of this.subscribers) {
        await subscriber(event);
      }
    } catch (error) {
      await this.publishDeadLetter(event, {
        code: this.errorCode(error),
        message: this.errorMessage(error),
        occurredAt: new Date().toISOString(),
      });
    } finally {
      clearInterval(timer);
    }
  }

  private async publishRawDeadLetter(
    rawMessage: string,
    error: unknown,
  ): Promise<void> {
    await this.runtime.producer.send({
      topic: this.config.deadLetterTopic,
      messages: [
        {
          value: JSON.stringify({
            type: 'invalid-event.dead-letter',
            occurredAt: new Date().toISOString(),
            rawMessage,
            failure: {
              code: 'INVALID_EVENT_ENVELOPE',
              message: this.errorMessage(error),
            },
          }),
        },
      ],
    });
  }

  private errorCode(error: unknown): string {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string') {
        return code;
      }
    }
    return 'PROCESSING_FAILED';
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
