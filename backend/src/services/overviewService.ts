import type { CustomerRepository } from "../repositories/interfaces.ts";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface CustomerOverviewMetrics {
  available: true;
  total: number;
  active: number;
  suspended: number;
  newLast7Days: number;
  newLast30Days: number;
}

export interface UnavailableDomainMetrics {
  available: false;
  reason: "not_implemented";
}

export interface AdminOverviewSummary {
  generatedAt: string;
  customers: CustomerOverviewMetrics;
  licenses: UnavailableDomainMetrics;
  activations: UnavailableDomainMetrics;
  telemetry: UnavailableDomainMetrics;
}

export interface OverviewServiceDeps {
  customerRepository: CustomerRepository;
  now?: () => Date;
}

/**
 * Provider-neutral OverviewService (Stage 2C-1: customer metrics only).
 *
 * Time-window semantics:
 * - Captures a single UTC reference time (`generatedAt`) per calculation.
 * - `newLast7Days`: inclusive UTC range `[generatedAt - 7d, generatedAt]`.
 * - `newLast30Days`: inclusive UTC range `[generatedAt - 30d, generatedAt]`.
 * - Future-dated timestamps (`created_at > generatedAt`) and invalid timestamps are excluded.
 * - Unimplemented domains (`licenses`, `activations`, `telemetry`) are explicitly returned
 *   as `{ available: false, reason: "not_implemented" }` — never fabricated zeroes.
 */
export class OverviewService {
  private readonly customerRepository: CustomerRepository;
  private readonly now: () => Date;

  constructor(deps: OverviewServiceDeps) {
    this.customerRepository = deps.customerRepository;
    this.now = deps.now ?? (() => new Date());
  }

  public async getOverview(): Promise<AdminOverviewSummary> {
    const referenceDate = this.now();
    const referenceMs = referenceDate.getTime();
    const referenceIso = referenceDate.toISOString();
    const since7dIso = new Date(referenceMs - SEVEN_DAYS_MS).toISOString();
    const since30dIso = new Date(referenceMs - THIRTY_DAYS_MS).toISOString();

    const [statusCounts, newLast7Days, newLast30Days] = await Promise.all([
      this.customerRepository.countByStatus(),
      this.customerRepository.countCreatedSince(since7dIso, referenceIso),
      this.customerRepository.countCreatedSince(since30dIso, referenceIso),
    ]);

    return {
      generatedAt: referenceIso,
      customers: {
        available: true,
        total: statusCounts.total,
        active: statusCounts.active,
        suspended: statusCounts.suspended,
        newLast7Days,
        newLast30Days,
      },
      licenses: { available: false, reason: "not_implemented" },
      activations: { available: false, reason: "not_implemented" },
      telemetry: { available: false, reason: "not_implemented" },
    };
  }
}
