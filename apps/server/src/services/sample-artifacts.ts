import type { Artifact } from '@orkeva/shared';

export const SAMPLE_GOAL = '给登录接口加上滑动窗口限流中间件并补全单元测试';

export const EXPLORE_ARTIFACT: Artifact = {
  summary:
    '登录入口位于 src/api/auth/login.ts（POST /api/auth/login），当前中间件链仅包含请求校验与日志，尚无限流保护；测试框架为 Vitest + Supertest，位于 tests/auth/。',
  decisions: [
    '采用滑动窗口计数器（Sliding Window）实现内存级限流中间件，默认 60s 内单 IP 最多 5 次登录尝试',
    '暴露可配置的 windowMs / maxRequests 选项，便于单元测试注入短时间窗口避免 sleep',
    '超限时返回 HTTP 429 与标准 Retry-After 响应头，保持与现有 ApiError 契约一致',
  ],
  openQuestions: [],
  filesChanged: 0,
  insertions: 0,
  deletions: 0,
  files: [
    {
      path: 'src/api/auth/login.ts',
      lineRange: '1-44',
      role: 'read',
      snippet: `export async function handleLogin(req: Request, res: Response) {
  const { email, password } = loginSchema.parse(req.body);
  const user = await authService.verifyCredentials(email, password);
  if (!user) return res.status(401).json({ error: 'INVALID_CREDENTIALS' });
  const token = await jwtService.sign({ sub: user.id, role: user.role });
  return res.status(200).json({ token, expiresIn: 3600 });
}`,
    },
    {
      path: 'src/middleware/index.ts',
      lineRange: '1-22',
      role: 'read',
      snippet: `export { requestLogger } from './requestLogger';
export { validateBody } from './validateBody';
export { requireAuth } from './requireAuth';`,
    },
    {
      path: 'tests/auth/login.test.ts',
      lineRange: '1-30',
      role: 'read',
      snippet: `describe('POST /api/auth/login', () => {
  it('returns 200 and JWT for valid credentials', async () => {
    const res = await request(app).post('/api/auth/login').send(validUser);
    expect(res.status).toBe(200);
  });
});`,
    },
  ],
};

export const LIMITER_ARTIFACT: Artifact = {
  summary:
    '新增滑动窗口限流中间件 src/middleware/rateLimit.ts，并在 src/api/auth/login.ts 路由挂载（60s / 5 req），同时通过 src/middleware/index.ts 导出。',
  decisions: [
    '使用 Map<string, number[]> 维护按客户端 IP 隔离的时间戳队列，并惰性清理过期窗口',
    '超限时写入 X-RateLimit-Limit / X-RateLimit-Remaining / Retry-After 响应头',
  ],
  openQuestions: [],
  filesChanged: 2,
  insertions: 68,
  deletions: 4,
  gitCheckpoint: 'ckpt-a4f8c1',
  files: [
    { path: 'src/middleware/rateLimit.ts', lineRange: '1-58', additions: 58, deletions: 0, role: 'created' },
    { path: 'src/api/auth/login.ts', lineRange: '12-26', additions: 10, deletions: 4, role: 'modified' },
  ],
  diff: `diff --git a/src/middleware/rateLimit.ts b/src/middleware/rateLimit.ts
new file mode 100644
index 0000000..8f4c12a
--- /dev/null
+++ b/src/middleware/rateLimit.ts
@@ -0,0 +1,36 @@
+import type { Request, Response, NextFunction } from 'express';
+
+export interface RateLimitOptions {
+  windowMs: number;
+  maxRequests: number;
+}
+
+export function createRateLimiter(options: RateLimitOptions) {
+  const buckets = new Map<string, number[]>();
+  return function rateLimit(req: Request, res: Response, next: NextFunction) {
+    const forwarded = req.headers['x-forwarded-for'];
+    const ip = String(forwarded ?? 'unknown').split(',')[0].trim();
+    const now = Date.now();
+    const hits = (buckets.get(ip) ?? []).filter((ts) => ts > now - options.windowMs);
+
+    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
+    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - hits.length)));
+
+    if (hits.length > options.maxRequests) {
+      const retryAfter = Math.ceil(options.windowMs / 1000);
+      res.setHeader('Retry-After', String(retryAfter));
+      return res.status(429).json({ error: 'RATE_LIMITED', retryAfter });
+    }
+
+    hits.push(now);
+    buckets.set(ip, hits);
+    return next();
+  };
+}
diff --git a/src/api/auth/login.ts b/src/api/auth/login.ts
index 3b91a04..c28f91e 100644
--- a/src/api/auth/login.ts
+++ b/src/api/auth/login.ts
@@ -1,6 +1,11 @@
 import { Router } from 'express';
 import { authService } from '../../services/auth';
+import { createRateLimiter } from '../../middleware/rateLimit';
 
 export const authRouter = Router();
-authRouter.post('/login', handleLogin);
+const loginRateLimiter = createRateLimiter({
+  windowMs: 60_000,
+  maxRequests: 5,
+});
+
+authRouter.post('/login', loginRateLimiter, handleLogin);`,
};

export const TESTS_ARTIFACT: Artifact = {
  summary:
    '新增 tests/auth/rateLimit.test.ts，覆盖 6 个核心场景：阈值内放行、第 6 次触发 429 + Retry-After、不同 IP 桶隔离、窗口过期自动恢复。',
  decisions: [
    '使用 vi.useFakeTimers() 精确推进 60s 滑动窗口，测试总耗时 < 120ms',
    '显式断言 X-RateLimit-Limit 与 Retry-After 响应头契约',
  ],
  openQuestions: [],
  filesChanged: 1,
  insertions: 56,
  deletions: 0,
  gitCheckpoint: 'ckpt-b9e2d4',
  files: [
    { path: 'tests/auth/rateLimit.test.ts', lineRange: '1-56', additions: 56, deletions: 0, role: 'created' },
  ],
  diff: `diff --git a/tests/auth/rateLimit.test.ts b/tests/auth/rateLimit.test.ts
new file mode 100644
index 0000000..77d4b21
--- /dev/null
+++ b/tests/auth/rateLimit.test.ts
@@ -0,0 +1,28 @@
+import { describe, it, expect, beforeEach, vi } from 'vitest';
+import request from 'supertest';
+import { createApp } from '../../src/app';
+
+describe('POST /api/auth/login rate limiting', () => {
+  beforeEach(() => {
+    vi.useFakeTimers();
+    vi.setSystemTime(new Date('2026-12-12T10:00:00Z'));
+  });
+
+  it('blocks the 6th attempt within 60s with HTTP 429', async () => {
+    const app = createApp();
+    for (let i = 0; i < 5; i++) {
+      const res = await request(app).post('/api/auth/login').send({ email: 'a@b.io', password: 'ok' });
+      expect(res.status).toBe(200);
+    }
+    const sixth = await request(app).post('/api/auth/login').send({ email: 'a@b.io', password: 'ok' });
+    expect(sixth.status).toBe(429);
+    expect(sixth.body.error).toBe('RATE_LIMITED');
+  });
+});`,
};

export const VERIFY_FAIL_ARTIFACT: Artifact = {
  summary:
    '单测失败（5/6 通过，1 失败）：第 6 次登录请求返回 200 而非预期 429——限流阈值判断存在 off-by-one（hits.length > maxRequests 应为 >=）且缺少 req.ip 回退。',
  decisions: [],
  openQuestions: [],
  filesChanged: 0,
  insertions: 0,
  deletions: 0,
  files: [{ path: 'src/middleware/rateLimit.ts', lineRange: '12-26', role: 'read' }],
  testResult: {
    command: 'pnpm test tests/auth/rateLimit.test.ts',
    exitCode: 1,
    passed: 5,
    failed: 1,
    durationMs: 418,
    errorSummary:
      'FAIL tests/auth/rateLimit.test.ts: expected 200 to be 429 (off-by-one > instead of >= & missing req.ip fallback)',
    output: ` RUN  v3.0.4

 ✓ tests/auth/login.test.ts (3 tests) 42ms
 ❯ tests/auth/rateLimit.test.ts (3 tests | 1 failed) 118ms
   × POST /api/auth/login rate limiting > blocks the 6th attempt within 60s with HTTP 429
     → AssertionError: expected 200 to be 429
       at tests/auth/rateLimit.test.ts:18:26

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 5 passed (6)
   Duration  418ms`,
  },
};

export const FIX_ARTIFACT: Artifact = {
  summary:
    '修复 src/middleware/rateLimit.ts 中的边界条件（hits.length >= options.maxRequests）并补齐客户端 IP 回退链（X-Forwarded-For → req.ip → socket.remoteAddress）。',
  decisions: [
    '在超限判断前精准计算剩余额度，第 6 次立即拦截返回 429',
    '缺省 X-Forwarded-For 时优先回退 req.ip 与 socket.remoteAddress',
  ],
  openQuestions: [],
  filesChanged: 1,
  insertions: 11,
  deletions: 4,
  gitCheckpoint: 'ckpt-f71e09',
  files: [{ path: 'src/middleware/rateLimit.ts', lineRange: '10-32', additions: 11, deletions: 4, role: 'modified' }],
  diff: `diff --git a/src/middleware/rateLimit.ts b/src/middleware/rateLimit.ts
index 8f4c12a..d91e402 100644
--- a/src/middleware/rateLimit.ts
+++ b/src/middleware/rateLimit.ts
@@ -10,13 +10,20 @@ export function createRateLimiter(options: RateLimitOptions) {
   return function rateLimit(req: Request, res: Response, next: NextFunction) {
     const forwarded = req.headers['x-forwarded-for'];
-    const ip = String(forwarded ?? 'unknown').split(',')[0].trim();
+    const rawIp =
+      typeof forwarded === 'string' && forwarded.length > 0
+        ? forwarded.split(',')[0].trim()
+        : req.ip || req.socket?.remoteAddress || '127.0.0.1';
+    const ip = rawIp || '127.0.0.1';
     const now = Date.now();
     const hits = (buckets.get(ip) ?? []).filter((ts) => ts > now - options.windowMs);
 
     res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
-    if (hits.length > options.maxRequests) {
+    if (hits.length >= options.maxRequests) {
+      res.setHeader('X-RateLimit-Remaining', '0');
       const retryAfter = Math.ceil(options.windowMs / 1000);
       res.setHeader('Retry-After', String(retryAfter));
       return res.status(429).json({ error: 'RATE_LIMITED', retryAfter });
     }`,
};

export const VERIFY_PASS_ARTIFACT: Artifact = {
  summary:
    '全部验证通过！6/6 单元测试绿灯（含边界 429 拦截、跨 IP 隔离与窗口自动恢复），TypeScript 类型检查零错误。',
  decisions: ['所有检查项通过，变更集可安全合入当前分支'],
  openQuestions: [],
  filesChanged: 0,
  insertions: 0,
  deletions: 0,
  files: [{ path: 'tests/auth/rateLimit.test.ts', lineRange: '1-56', role: 'read' }],
  testResult: {
    command: 'pnpm test tests/auth/rateLimit.test.ts && pnpm tsc --noEmit',
    exitCode: 0,
    passed: 6,
    failed: 0,
    durationMs: 362,
    output: ` RUN  v3.0.4

 ✓ tests/auth/login.test.ts (3 tests) 38ms
 ✓ tests/auth/rateLimit.test.ts (3 tests) 94ms

 Test Files  2 passed (2)
      Tests  6 passed (6)
   Duration  362ms

$ tsc --noEmit
Done in 0.84s with 0 errors.`,
  },
};
