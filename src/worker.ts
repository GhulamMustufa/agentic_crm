import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  process.env.BANKING_WORKER_ENABLED = 'true';
  const worker = await NestFactory.createApplicationContext(AppModule);
  worker.enableShutdownHooks();
}

void bootstrap();
