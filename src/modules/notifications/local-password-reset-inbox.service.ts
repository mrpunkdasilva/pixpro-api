import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

@Injectable()
export class LocalPasswordResetInbox {
  private readonly logger = new Logger(LocalPasswordResetInbox.name);

  constructor(private readonly config: ConfigService) {}

  /** Grava um link de redefinição em disco apenas no modo development, sem enviar e-mail real. */
  async deliver(email: string, token: string): Promise<void> {
    const directory = this.config.get<string>('LOCAL_PASSWORD_RESET_INBOX');
    if (!directory || this.config.get('NODE_ENV') !== 'development') return;

    try {
      const link = new URL(
        '/reset-password',
        this.config.get<string>('CORS_ORIGIN', 'http://localhost:4200'),
      );
      link.searchParams.set('token', token);

      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        join(directory, `${randomUUID()}.txt`),
        `Para: ${email}\nLink de redefinição (válido por 30 minutos):\n${link.href}\n`,
        { encoding: 'utf8', mode: 0o600, flag: 'wx' },
      );
    } catch {
      this.logger.warn('Falha ao gravar a mensagem na caixa de entrada local.');
    }
  }
}
