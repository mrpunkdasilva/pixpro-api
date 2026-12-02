process.env.NODE_ENV = 'test';
delete process.env.ADMIN_EMAIL;
delete process.env.ADMIN_PASSWORD;
process.env.JWT_SECRET = 'test-secret-key-min-32-characters-long';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-min-32-characters';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/pixpro-test';

process.env.MONGODB_READ_URI ??= 'mongodb://127.0.0.1:27020/pixpro_read_test';
process.env.KAFKA_IMAGES_TOPIC = 'pixpro.images.events';
process.env.KAFKA_IMAGES_DLQ_TOPIC = 'pixpro.images.dlq';
