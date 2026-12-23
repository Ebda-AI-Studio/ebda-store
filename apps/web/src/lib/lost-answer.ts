/** Codes that mean "no answer arrived", not "no": the request may or may not have been carried out. */
const LOST_ANSWER_CODES = ['NETWORK_ERROR', 'TIMEOUT', 'RATE_LIMITED', 'COMMIT_TIMEOUT'];

export const isLostAnswer = (code: string | undefined): boolean =>
  LOST_ANSWER_CODES.includes(code ?? '');
