import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

/** Centraliza a integração Mongoose; suas conexões são configuradas no AppModule. */
@Module({
  imports: [MongooseModule],
})
export class DatabaseModule {}
