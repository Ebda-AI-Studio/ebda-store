-- Gateway payout and courier remittance postings (plan 2026-11-14-gateway-payout-postings, Ruling PAYOUT-SCHEMA-1): three more
-- values on the journal source enum. Additive only: no existing row changes and no existing source is touched. The StoreDO
-- twin (CHECK on journal_entries.source) is widened by packages/cf-schema/migrations/store/0007_journal_sources.sql.
-- Postgres cannot remove an enum value, so a rollback leaves the values unused.
ALTER TYPE "JournalEntrySource" ADD VALUE IF NOT EXISTS 'gateway_payout';
ALTER TYPE "JournalEntrySource" ADD VALUE IF NOT EXISTS 'cod_remittance';
ALTER TYPE "JournalEntrySource" ADD VALUE IF NOT EXISTS 'bank_import';
