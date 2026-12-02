const { randomUUID } = require('node:crypto');
const { KafkaService } = require('../dist/modules/events/kafka.service');
const { CircuitBreakerRegistry } = require('../dist/modules/processing/circuit-breaker');
const { DeadLetterQueueService } = require('../dist/modules/processing/dead-letter-queue.service');
const { EventProcessingService } = require('../dist/modules/processing/event-processing.service');
const { ProcessingEventConsumer } = require('../dist/modules/processing/processing-event-consumer');
const { ProcessingHandlerRegistry } = require('../dist/modules/processing/processing-handler.registry');

const brokers = (process.env.KAFKA_BROKERS ?? 'localhost:9094')
  .split(',')
  .map((broker) => broker.trim())
  .filter(Boolean);
const eventId = randomUUID();
const processingTopic = 'pixpro.processing.integration-check';

async function main() {
  const kafka = new KafkaService({
    brokers,
    clientId: 'pixpro-pipeline-check',
    groupId: 'pixpro-pipeline-check',
    processingTopic,
    deadLetterTopic: 'pixpro.processing.dlq',
  });
  const handlers = new ProcessingHandlerRegistry();
  let resolveHandled;
  let timeout;
  const handled = new Promise((resolve, reject) => {
    resolveHandled = resolve;
    timeout = setTimeout(
      () => reject(new Error('The processing handler did not receive the Kafka event in 15 seconds')),
      15_000,
    );
  });

  handlers.register('processing.integration-check', (event) => {
    if (event.eventId === eventId) {
      resolveHandled(event);
    }
  });

  const processing = new EventProcessingService(
    new DeadLetterQueueService(),
    new CircuitBreakerRegistry(),
  );
  new ProcessingEventConsumer(kafka, processing, handlers).onModuleInit();

  try {
    await kafka.connect();
    await kafka.publishProcessingEvent({
      eventId,
      type: 'processing.integration-check',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: eventId,
      payload: { check: true, provider: 'integration-test' },
    });

    const received = await handled;
    console.log(`Kafka processing pipeline passed: ${received.eventId}`);
  } finally {
    clearTimeout(timeout);
    await kafka.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});