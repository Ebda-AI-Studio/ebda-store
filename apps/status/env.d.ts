import type { BackupReader } from './src/backup-watch';
import type { StatusStore } from './src/store';

declare global {
  namespace Cloudflare {
    interface Env {
      STATUS_STORE: DurableObjectNamespace<StatusStore>;
      /** R2 `ebda-db-backups`, typed to list + get only (Ruling BACKUP-WATCH-1): this Worker never writes or deletes a backup. */
      DB_BACKUPS: BackupReader;
      /** Shared secret for the authenticated incident endpoints (a Worker secret). */
      STATUS_SECRET?: string;
      /** Telegram alert bridge (Worker secrets): an incident opening/resolving is sent to Ahmad. */
      TELEGRAM_BOT_TOKEN?: string;
      TELEGRAM_ALERT_CHAT_ID?: string;
      EBDA_OS_BRAIN_URL?: string;
      EBDA_OS_INGEST_TOKEN?: string;
      FAIL_THRESHOLD?: string;
      RECOVER_THRESHOLD?: string;
    }
  }
}
export {};
