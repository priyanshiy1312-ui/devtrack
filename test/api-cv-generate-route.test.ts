import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/cv/generate/route";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  githubRequest: vi.fn(),
  generateResumeContent: vi.fn(),
  fromMock: vi.fn(),
  analysisResult: vi.fn(),
  cacheResult: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/lib/server-session", () => ({
  getServerSession: mocks.getServerSession,
}));

vi.mock("@/lib/auth", () => ({
  authOptions: {},
}));

vi.mock("@/lib/github-request", () => ({
  githubRequest: mocks.githubRequest,
}));

vi.mock("@/lib/cv/cv-ai-generator", () => ({
  generateResumeContent: mocks.generateResumeContent,
}));

vi.mock("@/lib/supabase", () => {
  const builder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(() => {
      const table = mocks.fromMock.mock.results.at(-1)?.value;
      return table === "cv_analyses"
        ? mocks.analysisResult()
        : mocks.cacheResult();
    }),
    upsert: mocks.upsert,
  };

  mocks.fromMock.mockImplementation((table: string) => {
    mocks.fromMock.mock.results;
    return table;
  });

  const queryBuilder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(),
    upsert: mocks.upsert,
  };

  mocks.fromMock.mockImplementation((table: string) => {
    queryBuilder.maybeSingle.mockImplementation(() =>
      table === "cv_analyses" ? mocks.analysisResult() : mocks.cacheResult()
    );
    return queryBuilder;
  });

  return {
    supabaseAdmin: {
      from: mocks.fromMock,
    },
  };
});

const classification = {
  primaryDomain: "FullStack",
  domains: [{ domain: "FullStack", score: 85, evidence: ["React"] }],
  techStack: { languages: [], frameworks: [], tools: [] },
  repositoryAnalyses: [],
  contributionScores: {
    totalPRsMerged: 10,
    totalCommits: 45,
    totalAdditions: 3200,
    totalDeletions: 950,
    totalReposContributed: 2,
    totalIssues: 4,
    totalReviews: 3,
    avgPRSize: 415,
    topLanguages: ["TypeScript"],
  },
  generatedAt: "2026-12-01T10:00:00.000Z",
};

const generatedContent = {
  role: "Full Stack Developer",
  professionalSummary: "Experienced full-stack developer.",
  bulletPoints: [],
  projectDescriptions: [],
  skillSummary: "TypeScript, React, Node.js",
  skills: [],
  generatedAt: "2026-12-01T10:00:00.000Z",
};

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/cv/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/cv/generate", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getServerSession.mockResolvedValue({
      githubId: `test-user-${Math.random()}`,
      githubLogin: "test-user",
      accessToken: "test-token",
      user: { name: "Test User", email: "test@example.com" },
    });

    mocks.analysisResult.mockResolvedValue({
      data: { analysis_data: classification },
      error: null,
    });

    mocks.cacheResult.mockResolvedValue({
      data: null,
      error: null,
    });

    mocks.upsert.mockResolvedValue({ data: null, error: null });

    mocks.generateResumeContent.mockResolvedValue(generatedContent);

    mocks.githubRequest.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        name: "Test User",
        login: "test-user",
        email: "test@example.com",
        location: "India",
        blog: "https://example.com",
      }),
    });
  });

  it("returns 401 when the user has no session", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const response = await POST(makeRequest({ role: "Developer" }));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("returns 400 when the role is missing", async () => {
    const response = await POST(makeRequest({}));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Missing required field: role",
    });
  });

  it("returns 404 when no analysis exists", async () => {
    mocks.analysisResult.mockResolvedValue({
      data: null,
      error: null,
    });

    const response = await POST(makeRequest({ role: "Developer" }));

    expect(response.status).toBe(404);
    expect(await response.json()).toHaveProperty("error");
  });

  it("handles a failed GitHub profile request without crashing", async () => {
    mocks.githubRequest.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ message: "API rate limit exceeded" }),
    });

    const response = await POST(makeRequest({ role: "Developer" }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.cached).toBe(false);
    expect(body.content.profile).toBeDefined();
  });

  it("generates resume content and returns the expected response", async () => {
    const response = await POST(makeRequest({ role: "Full Stack Developer" }));

    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.cached).toBe(false);
    expect(body.content).toBeDefined();
    expect(body.content.profile).toBeDefined();

    expect(mocks.generateResumeContent).toHaveBeenCalledWith(
      classification,
      "Full Stack Developer"
    );
    expect(mocks.upsert).toHaveBeenCalled();
  });

  it("returns 429 after the generation rate limit is exceeded", async () => {
    const userId = `rate-limit-user-${Date.now()}`;
    mocks.getServerSession.mockResolvedValue({
      githubId: userId,
      githubLogin: "rate-limit-user",
      user: { name: "Test User", email: "test@example.com" },
    });

    let lastResponse;

    for (let i = 0; i < 6; i++) {
      lastResponse = await POST(makeRequest({ role: "Developer" }));
    }

    expect(lastResponse?.status).toBe(429);
    expect(lastResponse?.headers.get("Retry-After")).toBeTruthy();
  });
});
