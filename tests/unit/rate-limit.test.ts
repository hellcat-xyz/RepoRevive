import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { clientIp, RateLimiter } from '@/server/rate-limit';

const h = (v: Record<string, string>) => new Headers(v);

describe('clientIp', () => {
  it('uses the rightmost X-Forwarded-For entry (the one the closest proxy appended)', () => {
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientIp(h({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 198.51.100.7' }))).toBe('198.51.100.7');
    expect(clientIp(h({ 'x-forwarded-for': ' , 198.51.100.7 , ' }))).toBe('198.51.100.7');
    expect(clientIp(h({ 'x-real-ip': '192.0.2.1' }))).toBe('192.0.2.1');
    expect(clientIp(h({}))).toBe('local');
  });

  it('regression: a client rotating a spoofed leftmost entry behind a proxy stays in one bucket', () => {
    const rl = new RateLimiter(5, 60_000, () => 0);
    const results = Array.from({ length: 20 }, (_, i) =>
      rl.check(clientIp(h({ 'x-forwarded-for': `10.0.0.${i}, 198.51.100.7` }))),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
  });

  it('P: client-controlled prefixes never change the key', () => {
    const ip = fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255)).map((p) => p.join('.'));
    fc.assert(
      fc.property(fc.array(ip, { maxLength: 6 }), ip, (spoofed, real) => {
        expect(clientIp(h({ 'x-forwarded-for': [...spoofed, real].join(', ') }))).toBe(real);
      }),
    );
  });
});
