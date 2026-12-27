import type { BoardObject } from '@mirro/shared';
import { z } from 'zod';
import type { WorkerConfig } from './config.js';

export const ClusterOutputSchema = z.object({
  clusters: z
    .array(
      z.object({
        label: z.string().min(1),
        noteIds: z.array(z.string().min(1)).min(1),
      }),
    )
    .min(1),
});
export type ClusterOutput = z.infer<typeof ClusterOutputSchema>;

export const DiagramOutputSchema = z.object({
  title: z.string().min(1),
  groups: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.string().min(1),
      }),
    )
    .optional(),
  nodes: z
    .array(
      z.object({
        key: z.string().min(1),
        type: z.enum(['rect', 'ellipse', 'sticky']).default('rect'),
        label: z.string().min(1),
        group: z.string().optional(),
      }),
    )
    .min(1),
  edges: z
    .array(
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        label: z.string().optional(),
      }),
    )
    .default([]),
});
export type DiagramOutput = z.infer<typeof DiagramOutputSchema>;

export const SummaryOutputSchema = z.object({
  title: z.string().min(1),
  overview: z.string().min(1),
  keyThemes: z.array(z.string().min(1)).min(1),
  decisions: z.array(z.string().min(1)).default([]),
  actionItems: z
    .array(
      z.object({
        task: z.string().min(1),
        owner: z.string().optional(),
        priority: z.enum(['high', 'medium', 'low']).optional(),
      }),
    )
    .min(1),
});
export type SummaryOutput = z.infer<typeof SummaryOutputSchema>;

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  const slice =
    firstBrace !== -1 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;
  return JSON.parse(slice);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 3,
): Promise<Response> {
  let lastRes: Response | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(45_000) });
    if (res.ok) return res;
    lastRes = res;
    if ((res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503) && attempt < maxAttempts) {
      await sleep(attempt * 1000);
      continue;
    }
    return res;
  }
  return lastRes!;
}

async function callStructuredLlm<S extends z.ZodTypeAny>(
  config: WorkerConfig,
  systemPrompt: string,
  userPrompt: string,
  schema: S,
): Promise<z.output<S>> {
  if (config.aiProvider === 'gemini' && config.aiApiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.aiModel)}:generateContent?key=${encodeURIComponent(config.aiApiKey)}`;
    const res = await fetchWithRetry(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const text =
      parts
        .filter((p) => !p.thought && typeof p.text === 'string' && p.text.trim().length > 0)
        .at(-1)?.text ?? parts[0]?.text;
    if (!text) throw new Error('Gemini returned empty response');
    return schema.parse(extractJsonObject(text));
  }

  if (config.aiProvider === 'openai_compatible' && config.aiApiKey) {
    const res = await fetchWithRetry(`${config.aiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.aiApiKey}`,
      },
      body: JSON.stringify({
        model: config.aiModel,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`LLM API failed (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('LLM returned empty response');
    return schema.parse(extractJsonObject(text));
  }

  throw new Error('NO_REMOTE_LLM');
}

// ============================================================================
// Smart deterministic heuristic implementations (used when AI_PROVIDER=mock
// or when no remote API key is configured during local dev/tests)
// ============================================================================

const TOPIC_RULES: Array<{ label: string; keywords: string[] }> = [
  {
    label: 'Performance & Reliability',
    keywords: ['slow', 'latency', 'fast', 'cache', 'redis', 'scale', 'timeout', 'crash', 'flaky', 'load', 'memory', 'fps', 'perf', 'uptime'],
  },
  {
    label: 'UX & Design',
    keywords: ['ui', 'ux', 'design', 'button', 'mobile', 'onboarding', 'canvas', 'dark', 'font', 'layout', 'user', 'click', 'flow', 'search', 'filter'],
  },
  {
    label: 'Backend, API & Data',
    keywords: ['api', 'db', 'database', 'postgres', 'sql', 'sync', 'crdt', 'auth', 'permission', 'role', 'token', 'security', 'webhook', 'queue', 'worker', 'backend'],
  },
  {
    label: 'Team Process & Delivery',
    keywords: ['sprint', 'retro', 'meeting', 'review', 'pr', 'ci', 'deploy', 'docs', 'test', 'handoff', 'pair', 'plan', 'release', 'roadmap'],
  },
];

function mockClusterStickies(stickies: BoardObject[]): ClusterOutput {
  const buckets = new Map<string, string[]>();
  const unmatched: BoardObject[] = [];

  for (const s of stickies) {
    const text = s.text.toLowerCase();
    let matchedLabel: string | null = null;
    let bestScore = 0;

    for (const rule of TOPIC_RULES) {
      const score = rule.keywords.reduce((acc, kw) => (text.includes(kw) ? acc + 1 : acc), 0);
      if (score > bestScore) {
        bestScore = score;
        matchedLabel = rule.label;
      }
    }

    if (matchedLabel) {
      const list = buckets.get(matchedLabel) ?? [];
      list.push(s.id);
      buckets.set(matchedLabel, list);
    } else {
      unmatched.push(s);
    }
  }

  if (unmatched.length > 0) {
    if (buckets.size === 0 && unmatched.length >= 4) {
      // Split evenly into 2 thematic groups using prominent words
      const half = Math.ceil(unmatched.length / 2);
      buckets.set('Core Ideas', unmatched.slice(0, half).map((s) => s.id));
      buckets.set('Follow-ups & Exploration', unmatched.slice(half).map((s) => s.id));
    } else {
      buckets.set('General Ideas', unmatched.map((s) => s.id));
    }
  }

  return {
    clusters: Array.from(buckets.entries()).map(([label, noteIds]) => ({
      label,
      noteIds,
    })),
  };
}

function mockTextToDiagram(prompt: string): DiagramOutput {
  const lower = prompt.toLowerCase();

  if (lower.includes('url shortener') || lower.includes('bitly') || lower.includes('short url')) {
    return {
      title: 'URL Shortener Architecture',
      groups: [
        { key: 'edge', label: 'Edge & Routing' },
        { key: 'core', label: 'Core Services' },
        { key: 'data', label: 'Storage & Analytics' },
      ],
      nodes: [
        { key: 'client', type: 'rect', label: 'Web / Mobile Client', group: 'edge' },
        { key: 'lb', type: 'rect', label: 'CDN & Load Balancer', group: 'edge' },
        { key: 'api', type: 'rect', label: 'URL Shortener API', group: 'core' },
        { key: 'keygen', type: 'rect', label: 'Base62 Key Generator', group: 'core' },
        { key: 'redirect', type: 'rect', label: 'Redirect Service (301/302)', group: 'core' },
        { key: 'cache', type: 'ellipse', label: 'Redis Hot Cache', group: 'data' },
        { key: 'db', type: 'ellipse', label: 'PostgreSQL / Sharded DB', group: 'data' },
        { key: 'queue', type: 'rect', label: 'Kafka / Click Queue', group: 'data' },
        { key: 'analytics', type: 'rect', label: 'Analytics Worker', group: 'data' },
      ],
      edges: [
        { from: 'client', to: 'lb', label: 'HTTPS' },
        { from: 'lb', to: 'api', label: 'POST /shorten' },
        { from: 'lb', to: 'redirect', label: 'GET /:code' },
        { from: 'api', to: 'keygen', label: 'Reserve ID' },
        { from: 'api', to: 'db', label: 'Write mapping' },
        { from: 'api', to: 'cache', label: 'Warm cache' },
        { from: 'redirect', to: 'cache', label: 'Lookup (hit)' },
        { from: 'redirect', to: 'db', label: 'Fallback (miss)' },
        { from: 'redirect', to: 'queue', label: 'Emit click event' },
        { from: 'queue', to: 'analytics', label: 'Aggregate metrics' },
      ],
    };
  }

  if (lower.includes('chat') || lower.includes('messaging') || lower.includes('whiteboard')) {
    return {
      title: 'Realtime Collaboration Architecture',
      groups: [
        { key: 'clients', label: 'Clients' },
        { key: 'realtime', label: 'Realtime Tier' },
        { key: 'storage', label: 'Persistence' },
      ],
      nodes: [
        { key: 'web', type: 'rect', label: 'Web / Mobile Clients', group: 'clients' },
        { key: 'gw', type: 'rect', label: 'API & WS Gateway', group: 'realtime' },
        { key: 'sync', type: 'rect', label: 'Realtime Sync Cluster', group: 'realtime' },
        { key: 'pubsub', type: 'ellipse', label: 'Redis Pub/Sub', group: 'realtime' },
        { key: 'db', type: 'ellipse', label: 'PostgreSQL Store', group: 'storage' },
        { key: 'worker', type: 'rect', label: 'Async Notification Worker', group: 'storage' },
      ],
      edges: [
        { from: 'web', to: 'gw', label: 'WSS / HTTPS' },
        { from: 'gw', to: 'sync', label: 'Stateful WS' },
        { from: 'sync', to: 'pubsub', label: 'Fan-out updates' },
        { from: 'sync', to: 'db', label: 'Persist deltas' },
        { from: 'pubsub', to: 'worker', label: 'Push events' },
      ],
    };
  }

  if (lower.includes('ecommerce') || lower.includes('e-commerce') || lower.includes('checkout') || lower.includes('payment')) {
    return {
      title: 'E-Commerce Checkout Architecture',
      groups: [
        { key: 'front', label: 'Storefront' },
        { key: 'services', label: 'Domain Services' },
        { key: 'infra', label: 'Data & Payments' },
      ],
      nodes: [
        { key: 'shop', type: 'rect', label: 'Storefront Web App', group: 'front' },
        { key: 'gw', type: 'rect', label: 'API Gateway', group: 'front' },
        { key: 'cart', type: 'rect', label: 'Cart & Inventory Service', group: 'services' },
        { key: 'order', type: 'rect', label: 'Order Orchestrator', group: 'services' },
        { key: 'pay', type: 'rect', label: 'Payment Provider (Stripe)', group: 'infra' },
        { key: 'db', type: 'ellipse', label: 'Orders PostgreSQL', group: 'infra' },
        { key: 'queue', type: 'rect', label: 'Fulfillment Queue', group: 'infra' },
      ],
      edges: [
        { from: 'shop', to: 'gw', label: 'REST' },
        { from: 'gw', to: 'cart', label: 'Check stock' },
        { from: 'gw', to: 'order', label: 'Place order' },
        { from: 'order', to: 'pay', label: 'Charge' },
        { from: 'order', to: 'db', label: 'Commit tx' },
        { from: 'order', to: 'queue', label: 'Dispatch shipment' },
      ],
    };
  }

  // Generic clean architecture derived from prompt text
  const cleanTitle = prompt
    .replace(/^(draw|create|build|design|generate)\s+(the\s+)?/i, '')
    .trim()
    .slice(0, 60);
  const title = cleanTitle
    ? cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1)
    : 'System Architecture Diagram';

  return {
    title,
    groups: [
      { key: 'entry', label: 'Client & Edge' },
      { key: 'app', label: 'Application Layer' },
      { key: 'data', label: 'Data & Async Layer' },
    ],
    nodes: [
      { key: 'client', type: 'rect', label: 'Client Application', group: 'entry' },
      { key: 'gateway', type: 'rect', label: 'API Gateway / Auth', group: 'entry' },
      { key: 'service', type: 'rect', label: `${title.slice(0, 26)} Service`, group: 'app' },
      { key: 'worker', type: 'rect', label: 'Async Background Worker', group: 'app' },
      { key: 'cache', type: 'ellipse', label: 'Redis Cache & Queue', group: 'data' },
      { key: 'db', type: 'ellipse', label: 'Primary Database', group: 'data' },
    ],
    edges: [
      { from: 'client', to: 'gateway', label: 'HTTPS' },
      { from: 'gateway', to: 'service', label: 'Authenticated RPC' },
      { from: 'service', to: 'db', label: 'Read / Write' },
      { from: 'service', to: 'cache', label: 'Cache & Enqueue' },
      { from: 'cache', to: 'worker', label: 'Consume jobs' },
      { from: 'worker', to: 'db', label: 'Persist results' },
    ],
  };
}

function mockSummarizeBoard(objects: BoardObject[]): SummaryOutput {
  const nonEmpty = objects.filter((o) => o.text.trim().length > 0);
  const frames = nonEmpty.filter((o) => o.type === 'frame');
  const stickies = nonEmpty.filter((o) => o.type === 'sticky');
  const shapes = nonEmpty.filter((o) => o.type === 'rect' || o.type === 'ellipse' || o.type === 'text');

  const keyThemes =
    frames.length > 0
      ? frames.slice(0, 5).map((f) => f.text.trim())
      : [
          `Brainstorm covers ${stickies.length} sticky notes and ${shapes.length} diagram components`,
          ...nonEmpty.slice(0, 3).map((o) => o.text.trim().slice(0, 80)),
        ];

  const actionCandidates = nonEmpty.filter((o) =>
    /\b(action|todo|fix|add|build|create|schedule|ship|test|update|investigate|improve|review)\b/i.test(
      o.text,
    ),
  );

  const actionItems =
    actionCandidates.length > 0
      ? actionCandidates.slice(0, 5).map((o, idx) => ({
          task: o.text.replace(/^action\s*:?\s*/i, '').trim().slice(0, 120),
          priority: (idx === 0 ? 'high' : 'medium') as 'high' | 'medium',
        }))
      : [
          {
            task: 'Assign owners and target dates to top prioritized themes from this board',
            priority: 'high' as const,
          },
          {
            task: 'Follow up on open questions and share exported board summary with stakeholders',
            priority: 'medium' as const,
          },
        ];

  const decisions = [
    `Captured ${objects.length} board items across ${Math.max(1, frames.length)} section(s)`,
    ...(stickies.length > 0
      ? [`Prioritized feedback from ${stickies.length} sticky note(s)`]
      : []),
  ];

  return {
    title: 'Board Summary & Action Items',
    overview: `Synthesized ${objects.length} items (${stickies.length} stickies, ${shapes.length} shapes/text, ${frames.length} frames) into key themes and concrete next steps.`,
    keyThemes: keyThemes.slice(0, 5),
    decisions,
    actionItems,
  };
}

// ============================================================================
// Public AI Facilitator Functions
// ============================================================================

export async function generateStickyClusters(
  config: WorkerConfig,
  stickies: BoardObject[],
): Promise<ClusterOutput> {
  if (config.aiProvider === 'mock' || !config.aiApiKey) {
    return mockClusterStickies(stickies);
  }

  const systemPrompt =
    'You are an expert workshop facilitator. Group the provided sticky notes into 2 to 5 concise, meaningful thematic clusters. Every single input note ID MUST appear in exactly one cluster. Return ONLY valid JSON matching: {"clusters":[{"label":"Theme Name","noteIds":["id1","id2"]}]}';

  const userPrompt = JSON.stringify({
    stickies: stickies.map((s) => ({ id: s.id, text: s.text || '(empty note)' })),
  });

  try {
    const raw = await callStructuredLlm(config, systemPrompt, userPrompt, ClusterOutputSchema);

    // Guarantee every input sticky ID is covered exactly once (defensive against LLM omissions)
    const validIds = new Set(stickies.map((s) => s.id));
    const assigned = new Set<string>();
    const cleaned: Array<{ label: string; noteIds: string[] }> = [];

    for (const c of raw.clusters) {
      const ids = c.noteIds.filter((id) => validIds.has(id) && !assigned.has(id));
      if (ids.length > 0) {
        ids.forEach((id) => assigned.add(id));
        cleaned.push({ label: c.label.slice(0, 60), noteIds: ids });
      }
    }

    const missing = stickies.map((s) => s.id).filter((id) => !assigned.has(id));
    if (missing.length > 0) {
      cleaned.push({ label: 'Other Notes', noteIds: missing });
    }

    return { clusters: cleaned };
  } catch (err) {
    console.warn('[ai-worker] Remote LLM cluster failed after retries, using resilient fallback:', err);
    return mockClusterStickies(stickies);
  }
}

export async function generateDiagramFromText(
  config: WorkerConfig,
  prompt: string,
): Promise<DiagramOutput> {
  if (config.aiProvider === 'mock' || !config.aiApiKey) {
    return mockTextToDiagram(prompt);
  }

  const systemPrompt =
    'You are a principal software architect. Convert the user request into a clean editable whiteboard diagram graph with 4 to 10 nodes, clear short labels, optional logical groups, and directed edges. Use "ellipse" for databases/caches and "rect" for services/clients/queues. Return ONLY valid JSON matching: {"title":"...","groups":[{"key":"g1","label":"..."}],"nodes":[{"key":"n1","type":"rect|ellipse|sticky","label":"...","group":"g1"}],"edges":[{"from":"n1","to":"n2","label":"..."}]}';

  try {
    const result = await callStructuredLlm(config, systemPrompt, prompt, DiagramOutputSchema);

    // Deduplicate node keys defensively against noisy LLM responses
    const seenKeys = new Set<string>();
    const uniqueNodes = result.nodes.filter((n) => {
      if (seenKeys.has(n.key)) return false;
      seenKeys.add(n.key);
      return true;
    });

    // Keep only edges referencing valid node keys
    return {
      ...result,
      nodes: uniqueNodes,
      edges: result.edges.filter(
        (e) => seenKeys.has(e.from) && seenKeys.has(e.to) && e.from !== e.to,
      ),
    };
  } catch (err) {
    console.warn('[ai-worker] Remote LLM diagram failed after retries, using resilient fallback:', err);
    return mockTextToDiagram(prompt);
  }
}

export async function generateBoardSummary(
  config: WorkerConfig,
  objects: BoardObject[],
): Promise<SummaryOutput> {
  if (config.aiProvider === 'mock' || !config.aiApiKey) {
    return mockSummarizeBoard(objects);
  }

  const systemPrompt =
    'You are an expert workshop facilitator. Summarize the whiteboard contents clearly with key themes, key decisions, and actionable next steps. Return ONLY valid JSON matching: {"title":"Board Summary","overview":"2-3 sentence summary","keyThemes":["..."],"decisions":["..."],"actionItems":[{"task":"...","owner":"optional","priority":"high|medium|low"}]}';

  const compactBoard = objects
    .filter((o) => o.text.trim().length > 0)
    .slice(0, 150)
    .map((o) => ({ type: o.type, text: o.text.trim().slice(0, 200) }));

  const userPrompt = JSON.stringify({
    objectCount: objects.length,
    items: compactBoard,
  });

  try {
    return await callStructuredLlm(config, systemPrompt, userPrompt, SummaryOutputSchema);
  } catch (err) {
    console.warn('[ai-worker] Remote LLM summary failed after retries, using resilient fallback:', err);
    return mockSummarizeBoard(objects);
  }
}
