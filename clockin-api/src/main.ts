import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { assertSafeDatabaseForServer } from './common/database-guard';
import { HttpExceptionFilter } from './common/http-exception.filter';

async function bootstrap() {
  assertSafeDatabaseForServer();
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  // Import previews can send up to IMPORT_MAX_ROWS (~2000) as JSON — default 100kb is too small.
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ extended: true, limit: '10mb' }));

  const frontendOrigins = (
    process.env.CORS_ORIGINS ?? 'http://localhost:3001,http://127.0.0.1:3001'
  )
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  app.enableCors({
    origin: frontendOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());

  const rawPort = process.env.PORT;
  const port =
    rawPort && String(rawPort).trim() !== ''
      ? Number(rawPort)
      : 3000;
  if (!Number.isFinite(port) || port < 0 || port >= 65536) {
    throw new Error(`Invalid PORT: ${JSON.stringify(rawPort)}`);
  }
  // Render port scan requires 0.0.0.0 — localhost-only binds are invisible.
  await app.listen(port, '0.0.0.0');
  console.log(`Listening on 0.0.0.0:${port}`);
}
bootstrap();
