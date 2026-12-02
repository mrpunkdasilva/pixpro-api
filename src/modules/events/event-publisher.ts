export type EventPayload = Record<string, unknown>;

// Porta de publicação de eventos. Classe abstrata para servir de token de DI.
export abstract class EventPublisher {
  // Contrato de publicação usado pela aplicação, independente do transporte concreto.
  abstract publish(topic: string, payload: EventPayload): Promise<void>;
}
