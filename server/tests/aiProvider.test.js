import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-minimum-32-characters-001';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-minimum-32-characters-002';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.BILLING_PROVIDER = 'mock';

const { validateAiConfig } = await import('../config/env.js');
const { connectDB, disconnectDB } = await import('../config/db.js');
const { AiProvider } = await import('../services/ai/AiProvider.js');
const { MockAiProvider } = await import('../services/ai/providers/MockAiProvider.js');
const { OpenAiProvider, normalizeOpenAiTokenUsage } = await import(
  '../services/ai/providers/OpenAiProvider.js'
);
const { createAiProvider, getAiProvider, resetAiProviderCache } = await import(
  '../services/ai/aiProviderFactory.js'
);
const { sanitizeSensitiveText } = await import('../utils/sanitizeError.js');
const { deleteWebsite } = await import('../services/websites/websiteService.js');
const { default: User } = await import('../models/User.js');
const { default: Website } = await import('../models/Website.js');
const { Audit } = await import('../models/Audit.js');
const { AiRecommendation } = await import('../models/AiRecommendation.js');

const SAMPLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overallSummary', 'items'],
  properties: {
    overallSummary: { type: 'string' },
    items: { type: 'array', items: { type: 'object' } },
  },
};

describe('Phase 4E.1 — AI Providers, Config Normalization & AiRecommendation Model', () => {
  let mongoServer;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await connectDB(mongoServer.getUri());
    await AiRecommendation.init();
    await Audit.init();
    await Website.init();
  });

  beforeEach(async () => {
    resetAiProviderCache();
    await Promise.all([
      AiRecommendation.deleteMany({}),
      Audit.deleteMany({}),
      Website.deleteMany({}),
      User.deleteMany({}),
    ]);
  });

  after(async () => {
    await disconnectDB();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  it('rejects unimplemented AiProvider base calls', async () => {
    const base = new AiProvider('custom-base');
    await assert.rejects(
      () => base.generateRecommendations({ systemPrompt: 's', userPrompt: 'u' }),
      /custom-base: generateRecommendations\(\) is not implemented/
    );
  });

  it('returns MockAiProvider via factory by default in test mode and rejects unsupported providers/config', () => {
    const provider = getAiProvider();
    assert.ok(provider instanceof MockAiProvider);
    assert.equal(provider.providerName, 'mock');

    assert.throws(
      () => createAiProvider({ provider: 'unsupported-llm' }),
      (err) => err.code === 'AI_UNSUPPORTED_PROVIDER'
    );

    assert.throws(
      () => validateAiConfig({ aiProvider: 'unsupported' }),
      /Invalid AI_PROVIDER/
    );
    assert.throws(
      () => validateAiConfig({ aiProvider: 'openai', openaiApiKey: '   ' }),
      /Missing required OPENAI_API_KEY/
    );
    assert.throws(
      () => validateAiConfig({ aiProvider: 'openai', aiModel: 'arbitrary-model', openaiApiKey: 'sk-test-1234567890abcdef' }),
      /Invalid AI_MODEL/
    );

    const validMockCfg = validateAiConfig({ aiProvider: 'mock', openaiApiKey: '' });
    assert.deepEqual(validMockCfg, { provider: 'mock', model: 'gpt-4o-mini' });
  });

  it('MockAiProvider generates deterministic schema-compliant output solely from supplied findings with zero network calls', async () => {
    const originalFetch = globalThis.fetch;
    const originalHttpReq = http.request;
    const originalHttpsReq = https.request;

    let networkCalled = false;
    globalThis.fetch = async () => {
      networkCalled = true;
      throw new Error('Unexpected fetch');
    };
    http.request = () => {
      networkCalled = true;
      throw new Error('Unexpected http.request');
    };
    https.request = () => {
      networkCalled = true;
      throw new Error('Unexpected https.request');
    };

    try {
      const mockProvider = createAiProvider({ provider: 'mock' });
      const suppliedFindings = [
        {
          checkId: 'seo_missing_title',
          category: 'seo',
          severity: 'critical',
          title: 'Missing <title> tag',
          description: 'Homepage lacks a title tag.',
          affectedUrl: 'https://example.com/',
          recommendation: 'Add a unique descriptive <title> tag.',
        },
        {
          checkId: 'perf_large_html',
          category: 'performance',
          severity: 'warning',
          title: 'Large HTML payload',
          description: 'Document exceeds 256 KB.',
          affectedUrl: 'https://example.com/pricing',
          recommendation: 'Reduce inline scripts or JSON blobs.',
        },
      ];

      const result = await mockProvider.generateRecommendations({
        systemPrompt: 'Generate structured remediation items.',
        userPrompt: `<UNTRUSTED_AUDIT_DATA>${JSON.stringify({ findings: suppliedFindings })}</UNTRUSTED_AUDIT_DATA>`,
        jsonSchema: SAMPLE_SCHEMA,
      });

      assert.equal(networkCalled, false);
      assert.equal(result.provider, 'mock');
      assert.ok(result.model.includes('mock'));
      assert.equal(typeof result.output.overallSummary, 'string');
      assert.equal(result.output.items.length, 2);

      const allowedCheckIds = new Set(suppliedFindings.map((f) => f.checkId));
      for (const item of result.output.items) {
        assert.ok(allowedCheckIds.has(item.findingRef));
        assert.equal(item.findingRef, item.checkId);
        assert.ok(['seo', 'accessibility', 'performance'].includes(item.category));
        assert.ok(['critical', 'warning', 'info'].includes(item.severity));
        assert.ok(['high', 'medium', 'low'].includes(item.priority));
        assert.ok(Array.isArray(item.implementationGuidance) && item.implementationGuidance.length > 0);
        assert.ok(Array.isArray(item.affectedPages) && item.affectedPages.length === 1);
      }

      assert.ok(result.tokenUsage.promptTokens > 0);
      assert.ok(result.tokenUsage.completionTokens > 0);
      assert.equal(
        result.tokenUsage.totalTokens,
        result.tokenUsage.promptTokens + result.tokenUsage.completionTokens
      );

      // Empty findings must not hallucinate issues.
      const emptyRes = await mockProvider.generateRecommendations({
        systemPrompt: 'Generate recommendations.',
        userPrompt: '<UNTRUSTED_AUDIT_DATA>{"findings":[]}</UNTRUSTED_AUDIT_DATA>',
        jsonSchema: SAMPLE_SCHEMA,
      });
      assert.equal(emptyRes.output.items.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
      http.request = originalHttpReq;
      https.request = originalHttpsReq;
    }
  });

  it('OpenAiProvider rejects missing API keys, normalizes SDK responses/usage, and handles malformed responses & errors safely', async () => {
    assert.throws(
      () => new OpenAiProvider({ apiKey: '' }),
      (err) => err.code === 'AI_CONFIGURATION_ERROR'
    );

    const capturedRequests = [];
    const fakeClientOk = {
      chat: {
        completions: {
          create: async (body, opts) => {
            capturedRequests.push({ body, opts });
            return {
              model: 'gpt-4o-mini-2024-07-18',
              usage: { prompt_tokens: 320, completion_tokens: 185, total_tokens: 505 },
              choices: [
                {
                  message: {
                    refusal: null,
                    content: JSON.stringify({
                      overallSummary: 'Fix the missing title tag first.',
                      items: [
                        {
                          findingRef: 'seo_missing_title',
                          checkId: 'seo_missing_title',
                          issueTitle: 'Missing <title> tag',
                          category: 'seo',
                          severity: 'critical',
                          priority: 'high',
                          explanation: 'No title tag was found.',
                          whyItMatters: 'Search engines rely on page titles.',
                          recommendedSolution: 'Add a descriptive title element.',
                          implementationGuidance: ['Edit base HTML layout.'],
                          expectedBenefit: 'Clearer SERP display.',
                          affectedPages: ['https://example.com/'],
                        },
                      ],
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    };

    const openAi = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      model: 'gpt-4o-mini',
      client: fakeClientOk,
    });

    const normalized = await openAi.generateRecommendations({
      systemPrompt: 'System guidance',
      userPrompt: 'User audit findings JSON',
      jsonSchema: SAMPLE_SCHEMA,
    });

    assert.equal(normalized.provider, 'openai');
    assert.equal(normalized.model, 'gpt-4o-mini-2024-07-18');
    assert.equal(normalized.output.items.length, 1);
    assert.deepEqual(normalized.tokenUsage, {
      promptTokens: 320,
      completionTokens: 185,
      totalTokens: 505,
    });
    assert.equal(capturedRequests[0].body.response_format.type, 'json_schema');
    assert.equal(capturedRequests[0].body.response_format.json_schema.strict, true);
    assert.equal(capturedRequests[0].body.max_completion_tokens, 2000);
    assert.ok(capturedRequests[0].opts.signal instanceof AbortSignal);

    assert.deepEqual(normalizeOpenAiTokenUsage({ input_tokens: 50, output_tokens: 20 }), {
      promptTokens: 50,
      completionTokens: 20,
      totalTokens: 70,
    });

    // Malformed JSON output rejected cleanly.
    const malformedProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      client: {
        chat: {
          completions: {
            create: async () => ({ choices: [{ message: { content: '{not-valid-json' } }] }),
          },
        },
      },
    });
    await assert.rejects(
      () =>
        malformedProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
        }),
      (err) => err.code === 'AI_MALFORMED_RESPONSE'
    );

    // Refusal rejected safely.
    const refusalProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      client: {
        chat: {
          completions: {
            create: async () => ({ choices: [{ message: { refusal: 'Policy refusal', content: null } }] }),
          },
        },
      },
    });
    await assert.rejects(
      () =>
        refusalProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
        }),
      (err) => err.code === 'AI_REFUSAL'
    );

    // Error leaking an API key must be scrubbed before propagation.
    const leakySecret = 'sk-proj-supersecretkeyvalue123456789';
    const erroringProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      client: {
        chat: {
          completions: {
            create: async () => {
              throw new Error(`Upstream failure with key ${leakySecret}`);
            },
          },
        },
      },
    });
    await assert.rejects(
      () =>
        erroringProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
        }),
      (err) => !err.message.includes(leakySecret) && err.message.includes('sk-***')
    );

    assert.equal(
      sanitizeSensitiveText(`Bearer ${leakySecret} failed`),
      'Bearer *** failed'
    );
  });

  it('validates AiRecommendation schema constraints, enforces unique index per audit execution, and cascades cleanup on website deletion', async () => {
    const user = await User.create({
      name: 'AI Model Tester',
      email: 'ai-model@example.com',
      password: 'Password123!',
    });

    const siteA = await Website.create({
      user: user._id,
      name: 'Site Alpha',
      url: 'https://alpha.example.com',
      normalizedUrl: 'https://alpha.example.com/',
    });
    const siteB = await Website.create({
      user: user._id,
      name: 'Site Beta',
      url: 'https://beta.example.com',
      normalizedUrl: 'https://beta.example.com/',
    });

    const auditA = await Audit.create({
      user: user._id,
      website: siteA._id,
      targetUrl: siteA.url,
      status: 'completed',
      winningExecutionId: 'exec-alpha-1',
    });
    const auditB = await Audit.create({
      user: user._id,
      website: siteB._id,
      targetUrl: siteB.url,
      status: 'completed',
      winningExecutionId: 'exec-beta-1',
    });

    const recA = await AiRecommendation.create({
      user: user._id,
      website: siteA._id,
      audit: auditA._id,
      auditExecutionId: 'exec-alpha-1',
      status: 'ready',
      provider: 'mock',
      model: 'gpt-4o-mini-mock',
      promptVersion: 'v1',
      generationCount: 1,
      generatedAt: new Date(),
      tokenUsage: { promptTokens: 200, completionTokens: 100, totalTokens: 300 },
      overallSummary: 'Fix missing title tag.',
      items: [
        {
          findingRef: 'seo_missing_title',
          checkId: 'seo_missing_title',
          issueTitle: 'Missing <title> tag',
          category: 'seo',
          severity: 'critical',
          priority: 'high',
          explanation: 'Homepage title is empty.',
          whyItMatters: 'Search snippets rely on page titles.',
          recommendedSolution: 'Add a unique <title> element.',
          implementationGuidance: ['Edit head partial', 'Deploy and verify'],
          expectedBenefit: 'Improved search visibility.',
          affectedPages: ['https://alpha.example.com/'],
        },
      ],
    });
    assert.equal(recA.toSafeObject().items.length, 1);

    // Failed state saves cleanly without exposing sensitive details.
    await AiRecommendation.create({
      user: user._id,
      website: siteB._id,
      audit: auditB._id,
      auditExecutionId: 'exec-beta-1',
      status: 'failed',
      provider: 'openai',
      model: 'gpt-4o-mini',
      error: { code: 'AI_TIMEOUT', message: 'AI recommendation request timed out.' },
    });

    // Duplicate (audit, auditExecutionId) blocked by unique compound index.
    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: siteA._id,
          audit: auditA._id,
          auditExecutionId: 'exec-alpha-1',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
        }),
      (err) => err.code === 11000
    );

    // Rejects invalid enums & negative token counts.
    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: siteA._id,
          audit: auditA._id,
          auditExecutionId: 'exec-alpha-invalid-status',
          status: 'unknown_status',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
        }),
      mongoose.Error.ValidationError
    );

    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: siteA._id,
          audit: auditA._id,
          auditExecutionId: 'exec-alpha-neg-tokens',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
          tokenUsage: { promptTokens: -5, completionTokens: 10, totalTokens: 5 },
        }),
      mongoose.Error.ValidationError
    );

    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: siteA._id,
          audit: auditA._id,
          auditExecutionId: 'exec-alpha-bad-enum',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
          items: [
            {
              findingRef: 'seo_missing_title',
              checkId: 'seo_missing_title',
              issueTitle: 'Test',
              category: 'invalid_cat',
              severity: 'critical',
              priority: 'high',
              explanation: 'e',
              whyItMatters: 'w',
              recommendedSolution: 'r',
              expectedBenefit: 'b',
            },
          ],
        }),
      mongoose.Error.ValidationError
    );

    // Deleting siteA removes siteA's AiRecommendation while preserving siteB's AiRecommendation.
    await deleteWebsite({ userId: user._id, websiteId: siteA._id });
    assert.equal(await AiRecommendation.countDocuments({ website: siteA._id }), 0);
    assert.equal(await AiRecommendation.countDocuments({ website: siteB._id }), 1);
  });

  it('enforces strict production AI configuration rules and factory fail-closed behavior', () => {
    // Production without explicit AI_PROVIDER must never silently fall back to mock.
    assert.throws(
      () => validateAiConfig({ aiProvider: '', nodeEnv: 'production' }),
      /Missing required AI_PROVIDER environment variable in production/
    );
    assert.throws(
      () => validateAiConfig({ aiProvider: undefined, nodeEnv: 'production' }),
      /Missing required AI_PROVIDER environment variable in production/
    );
    assert.throws(
      () => createAiProvider({ provider: '', nodeEnv: 'production' }),
      (err) => err.code === 'AI_CONFIGURATION_ERROR'
    );

    // Production selecting openai requires OPENAI_API_KEY.
    assert.throws(
      () => validateAiConfig({ aiProvider: 'openai', openaiApiKey: '', nodeEnv: 'production' }),
      /Missing required OPENAI_API_KEY/
    );

    // Explicit production configs succeed when valid.
    assert.deepEqual(
      validateAiConfig({
        aiProvider: 'openai',
        aiModel: 'gpt-4o-mini',
        openaiApiKey: 'sk-test-validkey1234567890',
        nodeEnv: 'production',
      }),
      { provider: 'openai', model: 'gpt-4o-mini' }
    );
    assert.deepEqual(
      validateAiConfig({ aiProvider: 'mock', nodeEnv: 'production' }),
      { provider: 'mock', model: 'gpt-4o-mini' }
    );

    // Development allows mock default cleanly.
    assert.deepEqual(
      validateAiConfig({ aiProvider: undefined, nodeEnv: 'development' }),
      { provider: 'mock', model: 'gpt-4o-mini' }
    );
  });

  it('handles AbortSignal cancellation, provider auth/rate-limit errors, empty choices, and missing output safely', async () => {
    const preAbortedController = new AbortController();
    preAbortedController.abort();

    let sdkCalledWhenPreAborted = false;
    const preAbortProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      client: {
        chat: {
          completions: {
            create: async () => {
              sdkCalledWhenPreAborted = true;
              return {};
            },
          },
        },
      },
    });

    await assert.rejects(
      () =>
        preAbortProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
          signal: preAbortedController.signal,
        }),
      (err) => err.code === 'AI_TIMEOUT' && err.statusCode === 504
    );
    assert.equal(sdkCalledWhenPreAborted, false);

    // Mid-flight AbortController abort cancels even if underlying call is slow.
    const slowController = new AbortController();
    const hangingProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      timeoutMs: 5000,
      client: {
        chat: {
          completions: {
            create: () => new Promise(() => {}),
          },
        },
      },
    });
    setTimeout(() => slowController.abort(), 30);
    await assert.rejects(
      () =>
        hangingProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
          signal: slowController.signal,
        }),
      (err) => err.code === 'AI_TIMEOUT' && err.statusCode === 504
    );

    // HTTP 401/429 & empty response mapping do not expose raw SDK errors.
    for (const [status, expectedCode, expectedStatus] of [
      [401, 'AI_AUTH_ERROR', 502],
      [429, 'AI_RATE_LIMITED', 503],
    ]) {
      const statusErrProvider = new OpenAiProvider({
        apiKey: 'sk-test-fakekey1234567890abcdef',
        client: {
          chat: {
            completions: {
              create: async () => {
                const sdkErr = new Error('raw internal upstream header error');
                sdkErr.status = status;
                throw sdkErr;
              },
            },
          },
        },
      });
      await assert.rejects(
        () =>
          statusErrProvider.generateRecommendations({
            systemPrompt: 's',
            userPrompt: 'u',
            jsonSchema: SAMPLE_SCHEMA,
          }),
        (err) =>
          err.code === expectedCode &&
          err.statusCode === expectedStatus &&
          !err.message.includes('raw internal upstream header error')
      );
    }

    // Missing message content rejected safely.
    const emptyContentProvider = new OpenAiProvider({
      apiKey: 'sk-test-fakekey1234567890abcdef',
      client: {
        chat: {
          completions: {
            create: async () => ({ choices: [{ message: { content: '   ' } }] }),
          },
        },
      },
    });
    await assert.rejects(
      () =>
        emptyContentProvider.generateRecommendations({
          systemPrompt: 's',
          userPrompt: 'u',
          jsonSchema: SAMPLE_SCHEMA,
        }),
      (err) => err.code === 'AI_MALFORMED_RESPONSE'
    );
  });

  it('enforces strict field/array validation, secret scrubbing, real MongoDB unique index, and concurrent duplicate rejection', async () => {
    const user = await User.create({
      name: 'Concurrent Tester',
      email: 'ai-concurrent@example.com',
      password: 'Password123!',
    });
    const website = await Website.create({
      user: user._id,
      name: 'Concurrent Site',
      url: 'https://concurrent.example.com',
      normalizedUrl: 'https://concurrent.example.com/',
    });
    const audit = await Audit.create({
      user: user._id,
      website: website._id,
      targetUrl: website.url,
      status: 'completed',
      winningExecutionId: 'exec-concurrent-1',
    });

    // Whitespace-only auditExecutionId must fail ValidationError cleanly.
    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: website._id,
          audit: audit._id,
          auditExecutionId: '   ',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
        }),
      mongoose.Error.ValidationError
    );

    // Negative generationCount or fractional token counts rejected.
    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: website._id,
          audit: audit._id,
          auditExecutionId: 'exec-neg-gen',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
          generationCount: -1,
        }),
      mongoose.Error.ValidationError
    );

    // Exceeding items array length (> 25) rejected.
    const baseItem = {
      findingRef: 'seo_missing_title',
      checkId: 'seo_missing_title',
      issueTitle: 'Missing title',
      category: 'seo',
      severity: 'critical',
      priority: 'high',
      explanation: 'Missing title',
      whyItMatters: 'SEO impact',
      recommendedSolution: 'Add title',
      expectedBenefit: 'Better snippets',
    };
    await assert.rejects(
      () =>
        AiRecommendation.create({
          user: user._id,
          website: website._id,
          audit: audit._id,
          auditExecutionId: 'exec-too-many-items',
          status: 'ready',
          provider: 'mock',
          model: 'gpt-4o-mini-mock',
          items: Array.from({ length: 26 }, () => baseItem),
        }),
      mongoose.Error.ValidationError
    );

    // Error message setter sanitizes any accidental sk- key string before persistence.
    const failedRec = await AiRecommendation.create({
      user: user._id,
      website: website._id,
      audit: audit._id,
      auditExecutionId: 'exec-scrubbed-err',
      status: 'failed',
      provider: 'openai',
      model: 'gpt-4o-mini',
      error: {
        code: 'AI_PROVIDER_ERROR',
        message: 'Failed with sk-proj-sensitivekeyvalue123456',
      },
    });
    assert.ok(!failedRec.error.message.includes('sensitivekeyvalue'));
    assert.ok(failedRec.error.message.includes('sk-***'));
    assert.equal(failedRec.toSafeObject().auditExecutionId, undefined);

    // Verify actual MongoDB unique index exists on collection.
    const indexes = await AiRecommendation.collection.indexes();
    const uniqIndex = indexes.find((idx) => idx.name === 'uniq_ai_rec_per_audit_execution');
    assert.ok(uniqIndex);
    assert.equal(uniqIndex.unique, true);
    assert.deepEqual(uniqIndex.key, { audit: 1, auditExecutionId: 1 });

    // Concurrent duplicate insertion for same (audit, auditExecutionId) allows exactly 1 winner.
    const concurrentResults = await Promise.allSettled([
      AiRecommendation.create({
        user: user._id,
        website: website._id,
        audit: audit._id,
        auditExecutionId: 'exec-concurrent-1',
        status: 'generating',
        provider: 'mock',
        model: 'gpt-4o-mini-mock',
      }),
      AiRecommendation.create({
        user: user._id,
        website: website._id,
        audit: audit._id,
        auditExecutionId: 'exec-concurrent-1',
        status: 'generating',
        provider: 'mock',
        model: 'gpt-4o-mini-mock',
      }),
    ]);

    const fulfilled = concurrentResults.filter((r) => r.status === 'fulfilled');
    const rejected = concurrentResults.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 11000);
  });
});
