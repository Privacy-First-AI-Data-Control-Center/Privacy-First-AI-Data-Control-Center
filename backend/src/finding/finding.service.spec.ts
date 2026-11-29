import { describe, expect, it, vi } from 'vitest';
import { FindingService } from './finding.service.js';
import { FindingStatus } from './enum/finding-status.enum.js';
import { Severity } from '../sensitive-data-type/enum/Severity.js';

describe('FindingService.statistics', () => {
  it('computes real numeric counts byStatus and bySeverity without NaN', async () => {
    const mockFindings = [
      {
        id: '1',
        status: FindingStatus.OPEN,
        sensetiveDataType: { severity: Severity.HIGH },
      },
      {
        id: '2',
        status: FindingStatus.OPEN,
        sensetiveDataType: { severity: Severity.CRITICAL },
      },
      {
        id: '3',
        status: FindingStatus.RESOLVED,
        sensetiveDataType: { severity: Severity.HIGH },
      },
    ];

    const findingsRepo = {
      find: vi.fn(async () => mockFindings),
    };

    const service = new FindingService(findingsRepo as never);
    const stats = await service.statistics(10);

    expect(stats.total).toBe(3);
    expect(stats.byStatus).toEqual({
      [FindingStatus.OPEN]: 2,
      [FindingStatus.RESOLVED]: 1,
    });
    expect(stats.bySeverity).toEqual({
      [Severity.HIGH]: 2,
      [Severity.CRITICAL]: 1,
    });

    for (const count of [...Object.values(stats.byStatus), ...Object.values(stats.bySeverity)]) {
      expect(Number.isNaN(count)).toBe(false);
    }
  });

  it('handles empty findings list cleanly', async () => {
    const findingsRepo = {
      find: vi.fn(async () => []),
    };

    const service = new FindingService(findingsRepo as never);
    const stats = await service.statistics(10);

    expect(stats).toEqual({
      total: 0,
      byStatus: {},
      bySeverity: {},
    });
  });
});
