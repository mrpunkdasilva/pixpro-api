import { Module } from '@nestjs/common';
import { CircuitBreakerRegistry } from './circuit-breaker';

@Module({
  providers: [CircuitBreakerRegistry],
  exports: [CircuitBreakerRegistry],
})
export class CircuitBreakerModule {}
