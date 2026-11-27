import type { LlmClient, LlmFixRequest, LlmReviewRequest, LlmUsage } from '../core/ports';

export interface LlmBudgetLimits {
  maxRequests: number;
  maxTokens: number;
}

export class LlmBudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmBudgetExceededError';
  }
}

/** Per-job request and token budget. Tokens are reported by the client after each call. */
export class LlmBudget {
  private requests = 0;
  private promptTokens = 0;
  private completionTokens = 0;
  exhausted: string | null = null;

  constructor(readonly limits: LlmBudgetLimits) {}

  /** Throws when another request would exceed the budget. */
  reserve(): void {
    if (this.requests >= this.limits.maxRequests)
      this.exhausted ??= `LLM request budget of ${this.limits.maxRequests} reached (LLM_MAX_REQUESTS).`;
    else if (this.promptTokens + this.completionTokens >= this.limits.maxTokens)
      this.exhausted ??= `LLM token budget of ${this.limits.maxTokens} reached (LLM_MAX_TOKENS).`;
    else {
      this.requests++;
      return;
    }
    throw new LlmBudgetExceededError(this.exhausted);
  }

  addTokens(u: { promptTokens?: number; completionTokens?: number }): void {
    this.promptTokens += Math.max(0, u.promptTokens ?? 0);
    this.completionTokens += Math.max(0, u.completionTokens ?? 0);
  }

  usage(): LlmUsage {
    return {
      requests: this.requests,
      promptTokens: this.promptTokens,
      completionTokens: this.completionTokens,
    };
  }
}

/** Wraps any client and enforces the budget before each request. */
export class BudgetedLlm implements LlmClient {
  readonly model?: string;
  readonly reviewEdits?: (req: LlmReviewRequest) => Promise<unknown>;

  constructor(
    private readonly inner: LlmClient,
    readonly budget: LlmBudget,
  ) {
    this.model = inner.model;
    if (inner.reviewEdits) {
      const review = inner.reviewEdits.bind(inner);
      this.reviewEdits = async (req) => {
        this.budget.reserve();
        return review(req);
      };
    }
  }

  async proposeEdits(req: LlmFixRequest): Promise<unknown> {
    this.budget.reserve();
    return this.inner.proposeEdits(req);
  }

  usage(): LlmUsage {
    return this.budget.usage();
  }
}
