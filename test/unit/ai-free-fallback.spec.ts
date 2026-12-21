import { describe, it, expect, afterEach, vi } from 'vitest';
import { z } from 'zod';

import { AiGatewayService, type IAiProvider } from '@/core/ai/ai-gateway.service';

const ENV_KEYS = [
  'AI_PROVIDER',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'GROQ_MODEL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_AI_MODEL',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
] as const;

function clearEnv() {
  for (const k of ENV_KEYS) {
    delete process.env[k];
  }
}

function stub(name: string, fail = false): IAiProvider {
  return {
    providerName: name,
    async generateCompletion() {
      if (fail) {
        throw new Error('429 rate limited');
      }
      return name;
    },
    async extractStructured<T>() {
      if (fail) {
        throw new Error('429 rate limited');
      }
      return { data: {} as T, confidence: 0.9, durationMs: 1 };
    },
  };
}

describe('AI free fallback chain', () => {
  afterEach(() => {
    clearEnv();
    vi.restoreAllMocks();
  });

  it('no keys: safe, mock only, DeepSeek path unchanged when only DeepSeek key', () => {
    clearEnv();
    const g = new AiGatewayService();
    expect(g.getProvider().providerName).toBe('mock');
    expect(g.providerOrder()).toEqual(['mock']);

    process.env.DEEPSEEK_API_KEY = 'test-deepseek-key-123456';
    const g2 = new AiGatewayService();
    expect(g2.getProvider().providerName).toBe('deepseek');
    expect(g2.providerOrder()).toEqual(['deepseek', 'mock']);
  });

  it('registers groq + cloudflare when env present, order gemini>groq>cloudflare>deepseek>openai>mock', () => {
    clearEnv();
    process.env.GEMINI_API_KEY = 'test-gemini-key-123456';
    process.env.GROQ_API_KEY = 'test-groq-key-123456';
    process.env.CLOUDFLARE_API_TOKEN = 'test-cf-token-123456';
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account-id';
    process.env.DEEPSEEK_API_KEY = 'test-deepseek-key-123456';
    process.env.OPENAI_API_KEY = 'test-openai-key-123456';
    const g = new AiGatewayService();
    expect(g.providerOrder()).toEqual([
      'gemini',
      'groq',
      'cloudflare',
      'deepseek',
      'openai',
      'mock',
    ]);
    expect(g.getProvider().providerName).toBe('gemini');
  });

  it('cloudflare needs both token and account id', () => {
    clearEnv();
    process.env.CLOUDFLARE_API_TOKEN = 'test-cf-token-123456';
    const g = new AiGatewayService();
    expect(g.providerOrder()).toEqual(['mock']);
  });

  it('falls back on 429 through chain', async () => {
    clearEnv();
    const g = new AiGatewayService();
    for (const n of ['gemini', 'groq', 'cloudflare']) {
      g.registerProvider(stub(n, true));
    }
    g.registerProvider(stub('deepseek'));
    const r = await g.extractStructuredWithFallback({
      systemPrompt: 'x',
      documentTextOrImageBase64: '{}',
      schema: z.object({}),
    });
    expect(r.providerUsed).toBe('deepseek');
  });

  it('never logs secret values on init failure path', () => {
    clearEnv();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.GROQ_API_KEY = 'super-secret-groq-value-999';
    process.env.CLOUDFLARE_API_TOKEN = 'super-secret-cf-value-999';
    process.env.CLOUDFLARE_ACCOUNT_ID = 'acct';
    new AiGatewayService();
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).not.toContain('super-secret');
  });
});
