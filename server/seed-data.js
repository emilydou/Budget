export const seedUsers = [
  { id: 'u1', name: 'Alex Chan', jobTitle: 'Senior Full-Stack Eng', avatar: 'AC', color: 'bg-indigo-600', role: 'manager' },
  { id: 'u2', name: 'Sarah Wong', jobTitle: 'Product Designer', avatar: 'SW', color: 'bg-emerald-600', role: 'member' },
  { id: 'u3', name: 'David Lee', jobTitle: 'Backend Architect', avatar: 'DL', color: 'bg-amber-600', role: 'manager' },
  { id: 'u4', name: 'Emily Cheung', jobTitle: 'QA & Release Lead', avatar: 'EC', color: 'bg-rose-600', role: 'member' },
];

export const seedProjects = [
  { id: 'p1', code: 'FIN-204', name: '跨境支付清结算核心升级', tag: '核心战略' },
  { id: 'p2', code: 'APP-108', name: '零售银行 Mobile App 3.0', tag: '客户体验' },
  { id: 'p3', code: 'DATA-09', name: '实时风控反欺诈数据中台', tag: '数据合规' },
  { id: 'p4', code: 'OPS-012', name: '自动化运维与云原生迁移', tag: '基础设施' },
];

export const seedHolidays = [
  { date: '2026-12-22', name: '冬至 (提前下班半天)', standardHours: 4, icon: '🥟', isOptional: true, enabled: false },
  { date: '2026-12-24', name: '平安夜 (下午半天假)', standardHours: 4, icon: '🔔', isOptional: true, enabled: false },
  { date: '2026-12-25', name: '圣诞节 (Christmas Day)', standardHours: 0, icon: '🎄', isOptional: false, enabled: true },
  { date: '2026-12-26', name: '圣诞节后第一个周日 (周六)', standardHours: 0, icon: '🎁', isOptional: false, enabled: true },
  { date: '2027-01-01', name: '元旦 (New Year Day)', standardHours: 0, icon: '🎆', isOptional: false, enabled: true },
  { date: '2027-02-06', name: '农历年初一 (周六)', standardHours: 0, icon: '🧧', isOptional: false, enabled: true },
  { date: '2027-02-08', name: '农历年初三', standardHours: 0, icon: '🧧', isOptional: false, enabled: true },
  { date: '2027-02-09', name: '农历年初四 (年初一补假)', standardHours: 0, icon: '🏮', isOptional: false, enabled: true },
];

const weekStarts = [
  '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21',
  '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18',
  '2027-01-25', '2027-02-01', '2027-02-08', '2027-02-15',
];

const allocationHours = {
  a1: [24, 24, 20, 16, 16, 24, 24, 20, 16, 16, 12, 20],
  a2: [16, 12, 16, 16, 8, 16, 8, 12, 16, 16, 12, 12],
  a3: [0, 0, 4, 0, 4, 0, 8, 8, 8, 8, 0, 8],
  a4: [32, 32, 24, 24, 24, 32, 28, 24, 24, 24, 16, 24],
  a5: [20, 20, 24, 16, 16, 20, 20, 20, 20, 20, 12, 20],
  a6: [16, 20, 16, 16, 12, 16, 16, 12, 16, 16, 12, 16],
  a7: [24, 24, 24, 20, 20, 24, 24, 24, 24, 24, 16, 24],
};

const allocationOwners = {
  a1: ['u1', 'p1'],
  a2: ['u1', 'p2'],
  a3: ['u1', 'p3'],
  a4: ['u2', 'p2'],
  a5: ['u3', 'p1'],
  a6: ['u3', 'p4'],
  a7: ['u4', 'p3'],
};

export const seedAllocations = Object.entries(allocationHours).map(([id, hours]) => ({
  id,
  userId: allocationOwners[id][0],
  projectId: allocationOwners[id][1],
  hours: Object.fromEntries(weekStarts.map((week, index) => [week, hours[index]])),
}));
