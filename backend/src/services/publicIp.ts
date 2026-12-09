import dns from 'node:dns';
import https from 'node:https';
import { BlockList, isIP, isIPv4 } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { ValidationError } from '../lib/errors.js';

// This check discovers the IPv4 address for an A record, so use IPv4 for the connection too.
const reserved = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) reserved.addSubnet(address, prefix);

export function publicIPv4(address: string): boolean {
  return isIPv4(address) && !reserved.check(address, 'ipv4');
}

export function ipCheckEndpoint(value: string): URL {
  const error = new ValidationError('Use a direct public HTTPS endpoint on port 443 without credentials.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw error;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      url.hostname.startsWith('[') || (isIP(url.hostname) && !publicIPv4(url.hostname))) throw error;
  return url;
}

export async function readPublicIp(body: AsyncIterable<Buffer>): Promise<string> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > 64) throw new ValidationError('IP check response is too large');
    chunks.push(chunk);
  }
  const ip = Buffer.concat(chunks).toString('utf8').trim();
  if (!publicIPv4(ip)) throw new ValidationError('IP check did not return a public IPv4 address');
  return ip;
}

export async function detectPublicIp(value: string): Promise<string> {
  const endpoint = ipCheckEndpoint(value);
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      https.get(endpoint, {
        agent: false,
        rejectUnauthorized: true,
        family: 4,
        signal: AbortSignal.timeout(10_000),
        // Validate the address returned directly to this socket. TLS still checks the hostname.
        lookup(hostname, _options, callback) {
          dns.lookup(hostname, { family: 4 }, (err, address) => {
            if (err || !publicIPv4(address)) {
              callback(new Error('Unreachable public endpoint'), '', 4);
              return;
            }
            callback(null, address, 4);
          });
        },
      }, resolve).on('error', reject);
    });
    try {
      // https.get leaves redirects to the caller. Only accept the original endpoint.
      if (response.statusCode !== 200) throw new ValidationError('IP check must return HTTP 200 directly');
      return await readPublicIp(response);
    } finally {
      response.destroy();
    }
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError('Could not reach the public IPv4 check endpoint over HTTPS');
  }
}
