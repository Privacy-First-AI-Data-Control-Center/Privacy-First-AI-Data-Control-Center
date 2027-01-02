import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
export function createOpenApi(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Privacy-First AI Data Control Center')
    .setDescription('API documentation')
    .setVersion('1.0')
    .addBearerAuth()
    .addSecurityRequirements('bearer')
    .build();

  const doc = SwaggerModule.createDocument(app, config);
  for (const path of [
    'auth/login',
    'auth/register',
    'auth/forgot-password',
    'auth/reset-password',
    'auth/resend-verification',
    'auth/verify-email',
    'auth/refresh',
    'agent/enrollments/complete',
  ]) {
    const operation = doc.paths['/api/v1/' + path]?.post;
    if (operation) operation.security = [];
  }
  return doc;
}
