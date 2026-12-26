export interface StatisticsSummary {
  users: number; activeUsers: number; disabledUsers: number; devices: number; boundDevices: number; releasedDevices: number;
  subscribedUsers: number; subscriptionCoverage: number; activeSubscriptionRecords: number; paidSubscriptionRecords: number; manualSubscriptionRecords: number; trialUsers: number;
}
export interface StatisticsDay { date: string; newUsers: number; newDevices: number; newSubscriptions: number; totalUsers: number; totalDevices: number; totalSubscriptions: number }
export interface StatisticsResult {
  summary: StatisticsSummary; daily: StatisticsDay[];
  periodTotals: { newUsers: number; newDevices: number; newSubscriptions: number };
  distribution: { key: string; label: string; value: number }[];
  range: { dateFrom: string; dateTo: string; tzOffset: number }; serverTime: string;
}
