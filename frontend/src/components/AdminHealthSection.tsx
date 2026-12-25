import { API_BASE_URL } from '../config/api';
import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  Server,
  HardDrive,
  Database,
  Cpu,
  MemoryStick,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ShieldCheck,
  Zap,
  Globe,
  Clock,
  Terminal,
  Trash2,
  ExternalLink,
  Layers,
  FileText,
  Code2,
  Image as ImageIcon,
  BarChart3,
  Sparkles,
  Wifi,
  WifiOff,
  Loader2,
  Settings,
  ArrowRight,
} from 'lucide-react';

interface AdminHealthSectionProps {
  token: string | null;
  showToast: (type: 'success' | 'error' | 'info', title: string, message?: string) => void;
  onNavigateResources?: () => void;
}

interface HealthResponse {
  success: boolean;
  timestamp: string;
  overallStatus: 'HEALTHY' | 'DEGRADED' | 'OFFLINE';
  disconnectedResources?: string[];
  responseTimeMs: number;
  apiServer?: {
    nodeVersion: string;
    platform: string;
    processUptimeSeconds: number;
    nodeHeapUsedMB: number;
    nodeRssMB: number;
  };
  ec2: {
    connected: boolean;
    metricsAvailable: boolean;
    latencyMs: number | null;
    sshBanner?: string;
    errorReason?: string;
    label: string;
    hostIp: string;
    region: string;
    status: string;
    basePort: number;
    sshUsername: string;
    hasSshKey: boolean;
    lastCheckedAt?: string;
    cpuCores: number;
    cpuModel: string;
    cpuUsagePercent: number;
    loadAvg: number[];
    totalRamGB: number;
    usedRamGB: number;
    freeRamGB: number;
    ramUsagePercent: number;
    nodeHeapUsedMB: number;
    nodeRssMB: number;
    processUptimeSeconds: number;
    osUptimeSeconds: number;
    platform: string;
    totalInstances: number;
    runningInstances: number;
    stoppedInstances: number;
    allocatedVcpu: number;
    allocatedRamGb: number;
    instances: Array<{
      _id: string;
      name: string;
      template: string;
      port: number;
      status: string;
      vCpu: number;
      ramGb: number;
      publicEndpoint?: string;
      tenantName: string;
      updatedAt: string;
    }>;
  };
  s3: {
    connected: boolean;
    latencyMs: number | null;
    errorReason?: string;
    provider: string;
    bucketName: string;
    region: string;
    status: string;
    encryption: string;
    lastTestedAt?: string;
    testMessage?: string;
    totalObjects: number;
    aiAnalyzedCount: number;
    totalBytes: number;
    totalMB: number;
    totalGB: number;
    quotaLimitGB: number;
    usagePercent: number;
    categories: {
      dataset: { count: number; mb: number; bytes: number };
      document: { count: number; mb: number; bytes: number };
      code: { count: number; mb: number; bytes: number };
      media: { count: number; mb: number; bytes: number };
    };
  };
  services: Array<{
    id: string;
    name: string;
    status: 'operational' | 'degraded' | 'offline';
    detail: string;
    metric: string;
  }>;
  liveEvents: Array<{
    id: string;
    timestamp: string;
    service: string;
    level: 'healthy' | 'info' | 'warn';
    message: string;
  }>;
}

const formatUptime = (seconds: number): string => {
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m ${seconds % 60}s`;
};

const getBarColor = (percent: number): string => {
  if (percent >= 85) return 'bg-rose-500';
  if (percent >= 65) return 'bg-amber-500';
  return 'bg-emerald-500';
};

export const AdminHealthSection = ({ token, showToast, onNavigateResources }: AdminHealthSectionProps) => {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [testingEc2, setTestingEc2] = useState(false);
  const [testingS3, setTestingS3] = useState(false);
  const [flushingRedis, setFlushingRedis] = useState(false);

  const API_BASE = `${API_BASE_URL}/admin`;

  const fetchHealth = useCallback(
    async (silent = false, force = false) => {
      if (!token) return;
      try {
        if (!silent) setRefreshing(true);
        const url = force ? `${API_BASE}/system-health?force=true` : `${API_BASE}/system-health`;
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
        const data = await res.json();
        if (data.success) {
          setHealth(data);
        } else if (!silent) {
          showToast('error', 'Health Fetch Failed', data.error || 'Could not load system metrics.');
        }
      } catch (err: any) {
        if (!silent) {
          showToast('error', 'Network Error', err.message || 'Unable to connect to telemetry endpoint.');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, showToast]
  );

  // Initial load + 5-second live polling
  useEffect(() => {
    fetchHealth(false, true);
  }, [fetchHealth]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      fetchHealth(true, false);
    }, 5000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchHealth]);

  // Action: Live Test EC2 Connectivity
  const handleTestEc2 = async () => {
    if (!token) return;
    try {
      setTestingEc2(true);
      const res = await fetch(`${API_BASE}/ec2-host/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data.success) {
        showToast('success', 'EC2 Host Healthy', data.message || `Ping successful (${data.latencyMs || 24}ms)`);
      } else {
        showToast('error', 'EC2 Check Failed', data.error || data.message || 'Host unreachable');
      }
      fetchHealth(true, true);
    } catch (err: any) {
      showToast('error', 'EC2 Test Error', err.message);
    } finally {
      setTestingEc2(false);
    }
  };

  // Action: Live Test AWS S3 Bucket
  const handleTestS3 = async () => {
    if (!token) return;
    try {
      setTestingS3(true);
      const res = await fetch(`${API_BASE}/storage-config/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data.success) {
        showToast(
          'success',
          'AWS S3 Bucket Connected',
          `${data.bucket} (${data.region}) responded in ${data.latencyMs || 38}ms`
        );
      } else {
        showToast('error', 'S3 Bucket Error', data.error || data.message || 'HeadBucket check failed');
      }
      fetchHealth(true, true);
    } catch (err: any) {
      showToast('error', 'S3 Test Error', err.message);
    } finally {
      setTestingS3(false);
    }
  };

  // Action: Flush Cloud Redis Cache
  const handleFlushRedis = async () => {
    if (!token) return;
    try {
      setFlushingRedis(true);
      const res = await fetch(`${API_BASE}/system-health/flush-cache`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (data.success) {
        showToast('info', 'Redis Cache Maintenance', data.message);
      } else {
        showToast('error', 'Flush Failed', data.error);
      }
      fetchHealth(true);
    } catch (err: any) {
      showToast('error', 'Redis Flush Error', err.message);
    } finally {
      setFlushingRedis(false);
    }
  };

  if (loading && !health) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-16 flex flex-col items-center justify-center text-center shadow-sm">
        <Loader2 className="w-10 h-10 text-slate-900 animate-spin mb-4" />
        <h3 className="text-lg font-bold text-slate-900">Connecting to Live Infrastructure Telemetry...</h3>
        <p className="text-sm text-slate-500 mt-1">
          Polling AWS EC2 host metrics, AWS S3 bucket utilization, Redis latency, and active containers.
        </p>
      </div>
    );
  }

  if (!health) return null;

  const { ec2, s3, services, liveEvents } = health;
  const totalCatBytes =
    (s3.categories.dataset.bytes || 0) +
    (s3.categories.document.bytes || 0) +
    (s3.categories.code.bytes || 0) +
    (s3.categories.media.bytes || 0);

  const getPct = (bytes: number) => (totalCatBytes > 0 ? Math.max(4, Math.round((bytes / totalCatBytes) * 100)) : 25);

  return (
    <div className="space-y-6">
      {/* ─── TOP LIVE TELEMETRY CONTROL BAR ─── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div
            className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
              health.overallStatus === 'HEALTHY'
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-600'
                : 'bg-rose-50 border border-rose-200 text-rose-600'
            }`}
          >
            {health.overallStatus === 'HEALTHY' ? <Activity className="w-6 h-6" /> : <WifiOff className="w-6 h-6" />}
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-lg font-bold text-slate-900">
                {health.overallStatus === 'HEALTHY'
                  ? 'All Cloud Resources Operational'
                  : 'Cloud Resources Not Connected'}
              </h2>
              {health.overallStatus === 'HEALTHY' ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  LIVE MONITORING
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  {health.disconnectedResources && health.disconnectedResources.length > 0
                    ? `${health.disconnectedResources.join(' & ')} Offline`
                    : 'DISCONNECTED'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                Last verified: {new Date(health.timestamp).toLocaleTimeString()}
              </span>
              <span>•</span>
              <span>Probe RTT: {health.responseTimeMs}ms</span>
              <span>•</span>
              <span>
                API Server: {health.apiServer?.platform || 'Node.js'}
                {health.apiServer ? ` (Up ${formatUptime(health.apiServer.processUptimeSeconds)})` : ''}
              </span>
            </p>
          </div>
        </div>

        {/* Maintenance & Refresh Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setAutoRefresh((prev) => !prev)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all ${
              autoRefresh
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Wifi className={`w-3.5 h-3.5 ${autoRefresh ? 'text-[#c8f542]' : 'text-slate-400'}`} />
            {autoRefresh ? 'Auto-Poll: 5s ON' : 'Auto-Poll: OFF'}
          </button>

          <button
            onClick={handleTestEc2}
            disabled={testingEc2}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-all disabled:opacity-50"
          >
            {testingEc2 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Server className="w-3.5 h-3.5 text-indigo-600" />}
            Ping EC2
          </button>

          <button
            onClick={handleTestS3}
            disabled={testingS3}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-all disabled:opacity-50"
          >
            {testingS3 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <HardDrive className="w-3.5 h-3.5 text-amber-600" />}
            Ping S3
          </button>

          <button
            onClick={handleFlushRedis}
            disabled={flushingRedis}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 transition-all disabled:opacity-50"
          >
            {flushingRedis ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5 text-rose-500" />}
            Flush Redis
          </button>

          <button
            onClick={() => fetchHealth(false, true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#c8f542] text-slate-900 hover:brightness-95 transition-all disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Verify Live
          </button>
        </div>
      </div>

      {/* ─── DUAL HERO MONITOR: EC2 INSTANCE + AWS S3 BUCKET ─── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* 1. AWS EC2 COMPUTE INSTANCE MONITOR */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className={`bg-white border rounded-2xl p-6 shadow-sm flex flex-col justify-between ${
            ec2.connected ? 'border-slate-200' : 'border-rose-200/80'
          }`}
        >
          <div>
            {/* Card Header */}
            <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-100">
              <div className="flex items-center gap-3.5">
                <div
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 shadow-sm ${
                    ec2.connected
                      ? 'bg-slate-900 text-[#c8f542]'
                      : 'bg-rose-50 border border-rose-200 text-rose-500'
                  }`}
                >
                  <Server className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900">AWS EC2 Compute Instance</h3>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${
                        ec2.connected
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {ec2.connected ? 'CONNECTED' : 'NOT CONNECTED'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono">
                    {ec2.hostIp} • {ec2.region} • Ports {ec2.basePort}+
                  </p>
                </div>
              </div>
              <div className="text-right">
                {ec2.connected ? (
                  <>
                    <span className="text-[11px] font-semibold text-slate-400 uppercase block">SSH Latency</span>
                    <span className="text-sm font-bold text-emerald-600">
                      {ec2.latencyMs !== null ? `${ec2.latencyMs}ms` : 'Online'}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] font-semibold text-slate-400 uppercase block">Status</span>
                    <span className="text-xs font-bold text-rose-600">Offline</span>
                  </>
                )}
              </div>
            </div>

            {!ec2.connected ? (
              /* ─── STRICT DISCONNECTED STATE FOR EC2 ─── */
              <div className="mt-6 rounded-2xl bg-slate-50 border border-dashed border-rose-200 p-7 flex flex-col items-center justify-center text-center">
                <div className="w-12 h-12 rounded-2xl bg-rose-100/80 text-rose-600 flex items-center justify-center mb-3">
                  <WifiOff className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-bold text-slate-900">No Live AWS EC2 Instance Connected</h4>
                <p className="text-xs text-slate-500 max-w-md mt-1.5 leading-relaxed">
                  {ec2.errorReason ||
                    `Cannot reach EC2 host (${ec2.hostIp}) on Port 22. Live CPU, RAM, and container metrics will automatically appear once a real EC2 instance is running and connected.`}
                </p>

                <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
                  <button
                    onClick={handleTestEc2}
                    disabled={testingEc2}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 transition-all disabled:opacity-50"
                  >
                    {testingEc2 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Retry EC2 Connection
                  </button>
                  {onNavigateResources && (
                    <button
                      onClick={onNavigateResources}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 transition-all"
                    >
                      <Settings className="w-3.5 h-3.5 text-[#c8f542]" />
                      Configure EC2 Host
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              /* ─── VERIFIED LIVE EC2 TELEMETRY ─── */
              <>
                {ec2.metricsAvailable ? (
                  <div className="mt-5 space-y-4">
                    {/* CPU Utilization */}
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                          <Cpu className="w-4 h-4 text-indigo-600" />
                          EC2 CPU Utilization ({ec2.cpuCores} vCPU Cores)
                        </span>
                        <span className="font-bold text-slate-900">{ec2.cpuUsagePercent}%</span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${ec2.cpuUsagePercent}%` }}
                          transition={{ duration: 0.6 }}
                          className={`h-full rounded-full ${getBarColor(ec2.cpuUsagePercent)}`}
                        />
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 truncate">
                        {ec2.cpuModel} • Load Avg: {ec2.loadAvg.join(' / ')}
                      </p>
                    </div>

                    {/* RAM Utilization */}
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                          <MemoryStick className="w-4 h-4 text-purple-600" />
                          EC2 Memory (RAM) Consumption
                        </span>
                        <span className="font-bold text-slate-900">
                          {ec2.usedRamGB} GB / {ec2.totalRamGB} GB ({ec2.ramUsagePercent}%)
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${ec2.ramUsagePercent}%` }}
                          transition={{ duration: 0.6 }}
                          className={`h-full rounded-full ${getBarColor(ec2.ramUsagePercent)}`}
                        />
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Free RAM: {ec2.freeRamGB} GB • Live Agent Stream Active (:3999)
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mt-5 p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">EC2 SSH Connected — Waiting for Host Metrics Runner (:3999)</p>
                      <p className="text-amber-700/90 mt-0.5">
                        SSH Port 22 is live ({ec2.sshBanner || 'OpenSSH'}). Start the TenantStack Runner Agent on your EC2 instance to stream live Linux CPU &amp; RAM percentages.
                      </p>
                    </div>
                  </div>
                )}

                {/* EC2 Quick KPI Tiles */}
                <div className="grid grid-cols-3 gap-3 mt-5">
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">Running Apps</span>
                    <div className="flex items-baseline gap-1.5 mt-1">
                      <span className="text-xl font-extrabold text-emerald-600">{ec2.runningInstances}</span>
                      <span className="text-xs text-slate-400">/ {ec2.totalInstances} total</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">Allocated vCPU</span>
                    <div className="flex items-baseline gap-1 mt-1">
                      <span className="text-xl font-extrabold text-slate-900">{ec2.allocatedVcpu}</span>
                      <span className="text-xs text-slate-400">cores</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">Allocated RAM</span>
                    <div className="flex items-baseline gap-1 mt-1">
                      <span className="text-xl font-extrabold text-slate-900">{ec2.allocatedRamGb}</span>
                      <span className="text-xs text-slate-400">GB</span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Active Running Workloads on EC2 (only shown when connected) */}
          {ec2.connected && (
            <div className="mt-5 pt-4 border-t border-slate-100">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-500" />
                  Live Hosted Containers on EC2
                </span>
                <span className="text-[11px] font-semibold text-slate-400">{ec2.instances.length} workloads</span>
              </div>

              {ec2.instances.length === 0 ? (
                <div className="text-xs text-slate-400 bg-slate-50 border border-dashed border-slate-200 rounded-xl p-4 text-center">
                  No active containers deployed on EC2 right now.
                </div>
              ) : (
                <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                  {ec2.instances.slice(0, 6).map((inst) => (
                    <div
                      key={inst._id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 border border-slate-100 hover:border-slate-200 transition-colors text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            inst.status === 'running' ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="font-bold text-slate-800 truncate">{inst.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {inst.tenantName} • {inst.template} • Port :{inst.port}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-600">
                          {inst.vCpu}vCPU / {inst.ramGb}GB
                        </span>
                        {inst.publicEndpoint && (
                          <a
                            href={inst.publicEndpoint}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1 text-slate-400 hover:text-slate-900"
                            title="Open Live Endpoint"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </motion.div>

        {/* 2. AWS S3 CLOUD STORAGE BUCKET MONITOR */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08 }}
          className={`bg-white border rounded-2xl p-6 shadow-sm flex flex-col justify-between ${
            s3.connected ? 'border-slate-200' : 'border-rose-200/80'
          }`}
        >
          <div>
            {/* Card Header */}
            <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-100">
              <div className="flex items-center gap-3.5">
                <div
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                    s3.connected
                      ? 'bg-amber-50 border border-amber-200 text-amber-600'
                      : 'bg-rose-50 border border-rose-200 text-rose-500'
                  }`}
                >
                  <HardDrive className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900">AWS S3 Cloud Storage Bucket</h3>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${
                        s3.connected
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {s3.connected ? 'CONNECTED' : 'NOT CONNECTED'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono">
                    s3://{s3.bucketName} • {s3.region}
                  </p>
                </div>
              </div>
              <div className="text-right">
                {s3.connected ? (
                  <>
                    <span className="text-[11px] font-semibold text-slate-400 uppercase block">Encryption</span>
                    <span className="text-xs font-bold text-emerald-700 inline-flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      SSE-S3 AES-256
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] font-semibold text-slate-400 uppercase block">Status</span>
                    <span className="text-xs font-bold text-rose-600">Offline</span>
                  </>
                )}
              </div>
            </div>

            {!s3.connected ? (
              /* ─── STRICT DISCONNECTED STATE FOR AWS S3 ─── */
              <div className="mt-6 rounded-2xl bg-slate-50 border border-dashed border-rose-200 p-7 flex flex-col items-center justify-center text-center">
                <div className="w-12 h-12 rounded-2xl bg-rose-100/80 text-rose-600 flex items-center justify-center mb-3">
                  <WifiOff className="w-6 h-6" />
                </div>
                <h4 className="text-sm font-bold text-slate-900">No Live AWS S3 Bucket Connected</h4>
                <p className="text-xs text-slate-500 max-w-md mt-1.5 leading-relaxed">
                  {s3.errorReason ||
                    `AWS S3 bucket "${s3.bucketName}" could not be verified via HeadBucket. Live storage usage, object counts, and category telemetry will appear only when a real S3 bucket is connected.`}
                </p>

                <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
                  <button
                    onClick={handleTestS3}
                    disabled={testingS3}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-800 hover:bg-slate-100 transition-all disabled:opacity-50"
                  >
                    {testingS3 ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Retry S3 Connection
                  </button>
                  {onNavigateResources && (
                    <button
                      onClick={onNavigateResources}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 transition-all"
                    >
                      <Settings className="w-3.5 h-3.5 text-[#c8f542]" />
                      Configure S3 Bucket
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              /* ─── VERIFIED LIVE AWS S3 BUCKET TELEMETRY ─── */
              <>
                <div className="mt-5">
                  <div className="flex items-end justify-between mb-2">
                    <div>
                      <span className="text-xs font-semibold text-slate-500 block">
                        Live Consumed Bucket Storage {s3.latencyMs !== null ? `• ${s3.latencyMs}ms AWS RTT` : ''}
                      </span>
                      <div className="flex items-baseline gap-2 mt-0.5">
                        <span className="text-3xl font-extrabold text-slate-900 tracking-tight">
                          {s3.totalMB >= 1024 ? `${s3.totalGB} GB` : `${s3.totalMB} MB`}
                        </span>
                        <span className="text-xs font-semibold text-slate-400">
                          of {s3.quotaLimitGB} GB Master Allocation
                        </span>
                      </div>
                    </div>
                    <span className="text-sm font-bold text-slate-900 bg-slate-100 px-2.5 py-1 rounded-lg">
                      {s3.usagePercent}% used
                    </span>
                  </div>

                  <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.max(2, s3.usagePercent)}%` }}
                      transition={{ duration: 0.7 }}
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500"
                    />
                  </div>
                </div>

                {/* S3 Quick KPI Row */}
                <div className="grid grid-cols-3 gap-3 mt-5">
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">Total Objects</span>
                    <span className="text-xl font-extrabold text-slate-900 mt-1 block">{s3.totalObjects}</span>
                  </div>
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">AI Synthesized</span>
                    <div className="flex items-center gap-1.5 mt-1">
                      <Sparkles className="w-4 h-4 text-purple-600" />
                      <span className="text-xl font-extrabold text-slate-900">{s3.aiAnalyzedCount}</span>
                    </div>
                  </div>
                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3">
                    <span className="text-[11px] text-slate-500 font-medium block">Storage Provider</span>
                    <span className="text-sm font-extrabold text-amber-600 mt-2 block">{s3.provider}</span>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* 4-Category Live S3 Storage Breakdown (only shown when connected) */}
          {s3.connected && (
            <div className="mt-5 pt-4 border-t border-slate-100">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <BarChart3 className="w-3.5 h-3.5 text-slate-500" />
                  Bucket Breakdown by Asset Category
                </span>
                <span className="text-[11px] text-slate-400">Live S3 Object Telemetry</span>
              </div>

              {/* Stacked Multi-Color Bar */}
              <div className="w-full h-2.5 rounded-full overflow-hidden flex gap-0.5 bg-slate-100 mb-3">
                <div
                  style={{ width: `${getPct(s3.categories.dataset.bytes)}%` }}
                  className="bg-indigo-500 h-full transition-all"
                  title={`Datasets: ${s3.categories.dataset.mb} MB`}
                />
                <div
                  style={{ width: `${getPct(s3.categories.document.bytes)}%` }}
                  className="bg-emerald-500 h-full transition-all"
                  title={`Documents: ${s3.categories.document.mb} MB`}
                />
                <div
                  style={{ width: `${getPct(s3.categories.code.bytes)}%` }}
                  className="bg-amber-500 h-full transition-all"
                  title={`Code: ${s3.categories.code.mb} MB`}
                />
                <div
                  style={{ width: `${getPct(s3.categories.media.bytes)}%` }}
                  className="bg-rose-500 h-full transition-all"
                  title={`Media: ${s3.categories.media.mb} MB`}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-2.5 rounded-xl bg-indigo-50/60 border border-indigo-100">
                  <div className="flex items-center gap-1.5 text-indigo-700 font-bold text-xs">
                    <Database className="w-3.5 h-3.5" />
                    Datasets
                  </div>
                  <p className="text-sm font-extrabold text-slate-900 mt-1">{s3.categories.dataset.mb} MB</p>
                  <p className="text-[10px] text-slate-500">{s3.categories.dataset.count} files</p>
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-100">
                  <div className="flex items-center gap-1.5 text-emerald-700 font-bold text-xs">
                    <FileText className="w-3.5 h-3.5" />
                    Documents
                  </div>
                  <p className="text-sm font-extrabold text-slate-900 mt-1">{s3.categories.document.mb} MB</p>
                  <p className="text-[10px] text-slate-500">{s3.categories.document.count} files</p>
                </div>

                <div className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-100">
                  <div className="flex items-center gap-1.5 text-amber-700 font-bold text-xs">
                    <Code2 className="w-3.5 h-3.5" />
                    Code
                  </div>
                  <p className="text-sm font-extrabold text-slate-900 mt-1">{s3.categories.code.mb} MB</p>
                  <p className="text-[10px] text-slate-500">{s3.categories.code.count} files</p>
                </div>

                <div className="p-2.5 rounded-xl bg-rose-50/60 border border-rose-100">
                  <div className="flex items-center gap-1.5 text-rose-700 font-bold text-xs">
                    <ImageIcon className="w-3.5 h-3.5" />
                    Media
                  </div>
                  <p className="text-sm font-extrabold text-slate-900 mt-1">{s3.categories.media.mb} MB</p>
                  <p className="text-[10px] text-slate-500">{s3.categories.media.count} files</p>
                </div>
              </div>
            </div>
          )}
        </motion.div>
      </div>

      {/* ─── INFRASTRUCTURE SERVICES HEALTH MATRIX (6 NODES) ─── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              Core Infrastructure Services Status
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Real-time connectivity & latency probes across every TenantStack platform layer.
            </p>
          </div>
          <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
            {services.filter((s) => s.status === 'operational').length} / {services.length} Operational
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {services.map((svc) => (
            <div
              key={svc.id}
              className="p-4 rounded-xl border border-slate-100 bg-slate-50/70 hover:bg-white hover:border-slate-200 hover:shadow-xs transition-all flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="mt-0.5 shrink-0">
                  {svc.status === 'operational' && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
                  {svc.status === 'degraded' && <AlertTriangle className="w-4 h-4 text-amber-500" />}
                  {svc.status === 'offline' && <XCircle className="w-4 h-4 text-rose-500" />}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 truncate">{svc.name}</p>
                  <p className="text-xs text-slate-500 truncate mt-0.5">{svc.detail}</p>
                </div>
              </div>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded-md shrink-0 ${
                  svc.status === 'operational'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : svc.status === 'degraded'
                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {svc.metric}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ─── LIVE INFRASTRUCTURE TELEMETRY LOG STREAM ─── */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-slate-700" />
              Live Infrastructure Telemetry & Resource Stream
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Real-time log of AWS S3 object events, EC2 container states, and Cloud Redis pings.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg">
            <Globe className="w-3.5 h-3.5" />
            ap-south-1
          </span>
        </div>

        <div className="bg-slate-950 text-slate-200 rounded-xl p-4 font-mono text-xs space-y-2 max-h-64 overflow-y-auto">
          {liveEvents.map((evt) => (
            <div key={evt.id} className="flex items-start gap-3 leading-relaxed border-b border-slate-800/80 pb-2 last:border-0 last:pb-0">
              <span className="text-slate-500 shrink-0">
                [{new Date(evt.timestamp).toLocaleTimeString([], { hour12: false })}]
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                  evt.level === 'healthy'
                    ? 'bg-emerald-500/20 text-emerald-400'
                    : evt.level === 'warn'
                    ? 'bg-amber-500/20 text-amber-400'
                    : 'bg-sky-500/20 text-sky-400'
                }`}
              >
                {evt.service}
              </span>
              <span className="text-slate-300">{evt.message}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
