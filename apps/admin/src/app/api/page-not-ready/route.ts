import { pageNotReadyResponse } from '@ebda/shared';

/** Where a ReadyForm goes if it is sent before the page's script runs. Never reads the body. */
export const dynamic = 'force-dynamic';
export const GET = (request: Request) => pageNotReadyResponse(request);
export const POST = (request: Request) => pageNotReadyResponse(request);
