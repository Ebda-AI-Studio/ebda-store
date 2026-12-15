#!/usr/bin/env node
/**
 * WebKit has no switch that maps every host name to this machine (Chromium has one, playwright.first-shop.config.ts). It has a proxy setting:
 * this proxy leads EVERY https address to the front of the local stack and refuses plain http, so nothing can reach a live address.
 */
import { createServer } from 'node:http';
import { connect } from 'node:net';

const FRONT = Number(process.env.FIRST_SHOP_PORT || 4943);
const server = createServer((_req, res) => res.writeHead(502).end('no plain http here'));
server.on('connect', (_req, client, head) => {
  const front = connect(FRONT, '127.0.0.1', () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    front.write(head);
    front.pipe(client).pipe(front);
  });
  front.on('error', () => client.destroy());
  client.on('error', () => front.destroy());
});
server.listen(Number(process.env.SAFARI_PROXY_PORT || 4945), '127.0.0.1');
