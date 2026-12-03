import { Response } from 'express';
import os from 'os';
import mongoose from 'mongoose';
import { AuthenticatedRequest } from '../../middleware/auth.middleware';
import User from '../users/user.model';
import Tenant from '../tenants/tenant.model';
import Invoice from '../subscriptions/invoice.model';
import PaidUser from '../payments/paidUser.model';
import Ec2Host from '../compute/ec2Host.model';
import ComputeInstance from '../compute/compute.model';
import StorageConfig from '../storage/storageConfig.model';
import StorageObject from '../storage/storage.model';
import { S3Service } from '../../services/s3.service';
import { getOrCreateMasterHost, pingTcpPort, fetchHostMetrics } from '../compute/compute.controller';
import { getRedisClient, isRedisActive } from '../../services/redis.service';

/**
 * 1. Admin Dashboard Stats
 * GET /api/v1/admin/stats
 */
export const getAdminStats = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const [
      totalUsers,
      totalTenants,
      activeTenants,
      totalPaidUsers,
      pendingApprovals,
      totalInvoices,
      suspendedTenants,
      failedInvoices,
      revenueAgg,
      monthlyRevenueAgg,
      planDistribution,
      recentUsers,
      recentInvoices,
      categoryDistribution,
    ] = await Promise.all([
      User.countDocuments(),
      Tenant.countDocuments(),
      Tenant.countDocuments({ status: 'ACTIVE' }),
      PaidUser.countDocuments({ status: 'ACTIVE' }),
      PaidUser.countDocuments({ status: 'PENDING_APPROVAL' }),
      Invoice.countDocuments(),
      Tenant.countDocuments({ status: 'SUSPENDED' }),
      Invoice.countDocuments({ status: 'FAILED' }),
      Invoice.aggregate([
        { $match: { status: 'PAID' } },
        { $group: { _id: null, totalRevenue: { $sum: '$amount' } } },
      ]),
      Invoice.aggregate([
        { $match: { status: 'PAID' } },
        {
          $group: {
            _id: {
              year: { $year: '$createdAt' },
              month: { $month: '$createdAt' },
            },
            revenue: { $sum: '$amount' },
            count: { $sum: 1 },
          },
        },
        { $sort: { '_id.year': -1, '_id.month': -1 } },
        { $limit: 12 },
      ]),
      PaidUser.aggregate([
        { $match: { status: 'ACTIVE' } },
        { $group: { _id: '$planName', count: { $sum: 1 }, revenue: { $sum: '$amountPaid' } } },
        { $sort: { count: -1 } },
      ]),
      User.find()
        .select('firstName lastName email developerRole tenantId createdAt')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      Invoice.find()
        .populate('tenantId', 'name')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      PaidUser.aggregate([
        { $match: { status: 'ACTIVE' } },
        { $group: { _id: '$category', count: { $sum: 1 }, revenue: { $sum: '$amountPaid' } } },
      ]),
    ]);

    const totalRevenue = revenueAgg.length > 0 ? revenueAgg[0].totalRevenue : 0;
    const freeUsers = totalUsers - totalPaidUsers;

    res.status(200).json({
      success: true,
      stats: {
        totalUsers,
        totalTenants,
        activeTenants,
        suspendedTenants,
        totalPaidUsers,
        pendingApprovals,
        failedInvoices,
        freeUsers,
        totalInvoices,
        totalRevenue,
        monthlyRevenue: monthlyRevenueAgg,
        planDistribution,
        categoryDistribution,
        recentUsers,
        recentInvoices,
      },
    });
  } catch (error: any) {
    console.error('Error fetching admin stats:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch admin stats' });
  }
};

/**
 * 2. Get All Users (with pagination)
 * GET /api/v1/admin/users?page=1&limit=20&search=
 */
export const getAllUsers = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const search = (req.query.search as string) || '';

    const query: any = {};
    if (search) {
      query.$or = [
        { firstName: { $regex: search, $options: 'i' } },
        { lastName: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ];
    }

    const [users, total] = await Promise.all([
      User.find(query)
        .select('-passwordHash')
        .populate('tenantId', 'name status subscriptionPlan computePlan storagePlan')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(query),
    ]);

    res.status(200).json({
      success: true,
      users,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch users' });
  }
};

/**
 * 3. Get All Tenants
 * GET /api/v1/admin/tenants?page=1&limit=20
 */
export const getAllTenants = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;

    const [tenants, total] = await Promise.all([
      Tenant.find()
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Tenant.countDocuments(),
    ]);

    res.status(200).json({
      success: true,
      tenants,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    console.error('Error fetching tenants:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch tenants' });
  }
};

/**
 * 4. Get All Subscriptions (Paid Users)
 * GET /api/v1/admin/subscriptions?page=1&limit=20&status=ACTIVE
 */
export const getAllSubscriptions = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const status = req.query.status as string;

    const query: any = {};
    if (status && status !== 'ALL') query.status = status;

    const [subscriptions, total] = await Promise.all([
      PaidUser.find(query)
        .populate('userId', 'firstName lastName email developerRole')
        .populate('tenantId', 'name status')
        .sort({ activatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      PaidUser.countDocuments(query),
    ]);

    res.status(200).json({
      success: true,
      subscriptions,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    console.error('Error fetching subscriptions:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch subscriptions' });
  }
};

/**
 * 5. Get All Invoices
 * GET /api/v1/admin/invoices?page=1&limit=20
 */
export const getAllInvoices = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;

    const [invoices, total] = await Promise.all([
      Invoice.find()
        .populate('tenantId', 'name')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Invoice.countDocuments(),
    ]);

    res.status(200).json({
      success: true,
      invoices,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    console.error('Error fetching invoices:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch invoices' });
  }
};

/**
 * 6. Approve Subscription
 * PUT /api/v1/admin/subscriptions/:id/approve
 */
export const approveSubscription = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const paidUser = await PaidUser.findById(id);

    if (!paidUser) {
      res.status(404).json({ error: 'Subscription not found' });
      return;
    }

    if (paidUser.status === 'ACTIVE') {
      res.status(400).json({ error: 'Subscription is already active' });
      return;
    }

    const tenant = await Tenant.findById(paidUser.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found' });
      return;
    }

    // Merge allocated resources
    const newInstances = paidUser.allocatedResources?.newInstances || [];
    const isCompute = paidUser.category === 'compute';
    
    const existingInstances = tenant.allocatedResources?.instances || [];
    const otherCategoryInstances = existingInstances.filter((inst: any) =>
      isCompute ? inst.type !== 'Compute' : inst.type !== 'Storage'
    );
    
    const mergedInstances = [...otherCategoryInstances, ...newInstances];

    const currentComputePlan = isCompute ? paidUser.planName : (tenant.computePlan || tenant.allocatedResources?.computePlan || null);
    const currentStoragePlan = !isCompute ? paidUser.planName : (tenant.storagePlan || tenant.allocatedResources?.storagePlan || null);
    const currentComputeExpires = isCompute ? paidUser.expiresAt : (tenant.allocatedResources?.computeExpiresAt || null);
    const currentStorageExpires = !isCompute ? paidUser.expiresAt : (tenant.allocatedResources?.storageExpiresAt || null);

    let compositePlanTitle = paidUser.planName;
    if (currentComputePlan && currentStoragePlan) {
      compositePlanTitle = `${currentComputePlan} & ${currentStoragePlan}`;
    } else if (currentComputePlan) {
      compositePlanTitle = currentComputePlan;
    } else if (currentStoragePlan) {
      compositePlanTitle = currentStoragePlan;
    }

    tenant.subscriptionPlan = compositePlanTitle;
    tenant.computePlan = currentComputePlan;
    tenant.storagePlan = currentStoragePlan;
    tenant.planCategory = paidUser.category;
    tenant.planBilling = paidUser.billing;
    tenant.status = 'ACTIVE';
    tenant.allocatedResources = {
      ...(tenant.allocatedResources || {}),
      instances: mergedInstances,
      computePlan: currentComputePlan,
      storagePlan: currentStoragePlan,
      computeExpiresAt: currentComputeExpires,
      storageExpiresAt: currentStorageExpires,
      lastUpdated: new Date(),
    };

    await tenant.save();

    paidUser.status = 'ACTIVE';
    await paidUser.save();

    res.status(200).json({
      success: true,
      message: 'Subscription approved successfully',
      subscription: paidUser,
    });
  } catch (error: any) {
    console.error('Error approving subscription:', error);
    res.status(500).json({ error: error.message || 'Failed to approve subscription' });
  }
};

/**
 * 7. Decline Subscription
 * PUT /api/v1/admin/subscriptions/:id/decline
 */
export const declineSubscription = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const paidUser = await PaidUser.findById(id);

    if (!paidUser) {
      res.status(404).json({ error: 'Subscription not found' });
      return;
    }

    if (paidUser.status !== 'PENDING_APPROVAL') {
      res.status(400).json({ error: 'Only pending subscriptions can be declined' });
      return;
    }

    paidUser.status = 'CANCELLED';
    await paidUser.save();

    // If tenant exists and was in PENDING state, update to INACTIVE
    if (paidUser.tenantId) {
      const tenant = await Tenant.findById(paidUser.tenantId);
      if (tenant && tenant.status === 'PENDING') {
        tenant.status = 'INACTIVE';
        await tenant.save();
      }
    }

    res.status(200).json({
      success: true,
      message: 'Subscription declined successfully',
      subscription: paidUser,
    });
  } catch (error: any) {
    console.error('Error declining subscription:', error);
    res.status(500).json({ error: error.message || 'Failed to decline subscription' });
  }
};

/**
 * Helper: Get or Initialize Super Admin S3 Storage Configuration
 */
export const getOrCreateStorageConfig = async () => {
  let config = await StorageConfig.findOne({ isDefault: true });
  if (!config) {
    config = await StorageConfig.create({
      provider: 'AWS_S3',
      bucketName: process.env.S3_BUCKET_NAME || 'tenantstack-storage',
      region: process.env.AWS_REGION || 'ap-south-1',
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
      status: (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_ACCESS_KEY_ID.length > 8) ? 'connected' : 'not_configured',
      isDefault: true,
      notes: 'Master AWS S3 Cloud Storage configuration managed by Super Admin',
    });
  }
  return config;
};

/**
 * 8. Consolidated Admin Resources & Telemetry Overview
 * GET /api/v1/admin/resources
 */
export const getAdminResources = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const [masterHost, storageConfig, totalInstances, runningInstances, totalStorageObjects, storageSizeAgg, totalTenants, hostedInstances] =
      await Promise.all([
        getOrCreateMasterHost(),
        getOrCreateStorageConfig(),
        ComputeInstance.countDocuments({ status: { $ne: 'terminated' } }),
        ComputeInstance.countDocuments({ status: 'running' }),
        StorageObject.countDocuments(),
        StorageObject.aggregate([{ $group: { _id: null, totalBytes: { $sum: '$fileSizeBytes' } } }]),
        Tenant.countDocuments({ status: 'ACTIVE' }),
        ComputeInstance.find({ status: { $ne: 'terminated' } })
          .populate('tenantId', 'name subdomain plan')
          .sort({ updatedAt: -1 })
          .limit(25)
          .lean(),
      ]);

    const totalStorageBytes = storageSizeAgg.length > 0 ? storageSizeAgg[0].totalBytes : 0;
    const totalStorageMB = Number((totalStorageBytes / (1024 * 1024)).toFixed(2));

    res.status(200).json({
      success: true,
      ec2Host: {
        _id: masterHost._id,
        label: masterHost.label,
        hostIp: masterHost.hostIp,
        sshUsername: masterHost.sshUsername,
        hasSshKey: !!masterHost.sshKey,
        region: masterHost.region,
        status: masterHost.status,
        basePort: masterHost.basePort,
        totalAppsHosted: totalInstances,
        lastCheckedAt: masterHost.lastCheckedAt,
        notes: masterHost.notes,
      },
      storageConfig: {
        _id: storageConfig._id,
        provider: storageConfig.provider,
        bucketName: storageConfig.bucketName,
        region: storageConfig.region,
        accessKeyId: storageConfig.accessKeyId,
        hasSecretKey: !!storageConfig.secretAccessKey,
        secretAccessKeyMasked: storageConfig.secretAccessKey ? '••••••••••••••••' : '',
        status: storageConfig.status,
        lastTestedAt: storageConfig.lastTestedAt,
        testMessage: storageConfig.testMessage,
        notes: storageConfig.notes,
      },
      telemetry: {
        totalInstances,
        runningInstances,
        totalStorageObjects,
        totalStorageBytes,
        totalStorageMB,
        totalTenants,
      },
      instances: hostedInstances,
    });
  } catch (error: any) {
    console.error('Error fetching admin resources:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch admin resources' });
  }
};

/**
 * 9. Get S3 Storage Configuration
 * GET /api/v1/admin/storage-config
 */
export const getAdminStorageConfig = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const config = await getOrCreateStorageConfig();
    res.status(200).json({
      success: true,
      storageConfig: {
        _id: config._id,
        provider: config.provider,
        bucketName: config.bucketName,
        region: config.region,
        accessKeyId: config.accessKeyId,
        hasSecretKey: !!config.secretAccessKey,
        secretAccessKeyMasked: config.secretAccessKey ? '••••••••••••••••' : '',
        status: config.status,
        lastTestedAt: config.lastTestedAt,
        testMessage: config.testMessage,
        notes: config.notes,
      },
    });
  } catch (error: any) {
    console.error('Error getting storage config:', error);
    res.status(500).json({ error: error.message || 'Failed to get storage configuration' });
  }
};

/**
 * 10. Update S3 Storage Configuration
 * PUT /api/v1/admin/storage-config
 */
export const updateAdminStorageConfig = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { provider, bucketName, region, accessKeyId, secretAccessKey, notes } = req.body;

    let config = await StorageConfig.findOne({ isDefault: true });
    if (!config) {
      config = new StorageConfig({ isDefault: true });
    }

    if (provider) config.provider = provider;
    if (bucketName) config.bucketName = bucketName.trim();
    if (region) config.region = region.trim();
    if (accessKeyId !== undefined) config.accessKeyId = accessKeyId.trim();
    
    // Only update secret key if provided and not the masked placeholder
    if (secretAccessKey && secretAccessKey !== '••••••••••••••••') {
      config.secretAccessKey = secretAccessKey.trim();
    }

    if (notes !== undefined) config.notes = notes.trim();

    await config.save();

    // Propagate to runtime S3Service
    S3Service.setRuntimeConfig({
      bucketName: config.bucketName,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      provider: config.provider as any,
    });
    cloudProbeCache = null;

    res.status(200).json({
      success: true,
      message: 'AWS S3 Cloud Storage configuration saved successfully.',
      storageConfig: {
        _id: config._id,
        provider: config.provider,
        bucketName: config.bucketName,
        region: config.region,
        accessKeyId: config.accessKeyId,
        hasSecretKey: !!config.secretAccessKey,
        secretAccessKeyMasked: config.secretAccessKey ? '••••••••••••••••' : '',
        status: config.status,
        lastTestedAt: config.lastTestedAt,
        notes: config.notes,
      },
    });
  } catch (error: any) {
    console.error('Error updating storage config:', error);
    res.status(500).json({ error: error.message || 'Failed to update storage configuration' });
  }
};

/**
 * 11. Test S3 Bucket Connection
 * POST /api/v1/admin/storage-config/test
 */
export const testAdminStorageConfig = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { bucketName, region, accessKeyId, secretAccessKey } = req.body || {};

    const config = await getOrCreateStorageConfig();

    // Use passed credentials or fall back to stored credentials
    const testBucket = bucketName?.trim() || config.bucketName;
    const testRegion = region?.trim() || config.region;
    const testAccessKey = accessKeyId?.trim() || config.accessKeyId;
    const testSecretKey =
      secretAccessKey && secretAccessKey !== '••••••••••••••••'
        ? secretAccessKey.trim()
        : config.secretAccessKey;

    const result = await S3Service.testConnection({
      bucketName: testBucket,
      region: testRegion,
      accessKeyId: testAccessKey,
      secretAccessKey: testSecretKey,
    });

    config.status = result.success ? 'connected' : 'error';
    config.lastTestedAt = new Date();
    config.testMessage = result.message;
    await config.save();
    cloudProbeCache = null;

    res.status(200).json({
      success: result.success,
      message: result.message,
      latencyMs: result.latencyMs,
      bucket: result.bucket || testBucket,
      region: result.region || testRegion,
      status: config.status,
    });
  } catch (error: any) {
    console.error('Error testing S3 configuration:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to test S3 bucket connection',
    });
  }
};

// Lightweight in-memory live probe cache (10s TTL) so 5s polling stays fast
// while ?force=true (manual refresh / ping) always performs immediate real-time probes.
interface LiveCloudProbeCache {
  checkedAt: number;
  ec2Key: string;
  s3Key: string;
  ec2: {
    connected: boolean;
    metricsAvailable: boolean;
    latencyMs: number | null;
    sshBanner?: string;
    errorReason?: string;
    remoteHost: {
      totalRamMb: number;
      usedRamMb: number;
      freeRamMb: number;
      ramUsagePercent: number;
      cpuUsagePercent: number;
      loadAvg: number[];
      cpuCount: number;
    } | null;
  };
  s3: {
    connected: boolean;
    latencyMs: number | null;
    errorReason?: string;
  };
}

let cloudProbeCache: LiveCloudProbeCache | null = null;
const PROBE_CACHE_TTL_MS = 10000;

/**
 * 12. Live System Health & Resource Monitoring (EC2 + AWS S3 + Redis + MongoDB + Containers)
 * GET /api/v1/admin/system-health
 * Strictly validates real live connectivity for AWS EC2 (TCP Port 22 + Runner Agent)
 * and AWS S3 (HeadBucketCommand). Never fakes local laptop stats as AWS EC2.
 */
export const getAdminSystemHealth = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const startTime = Date.now();
    const forceProbe = req.query.force === 'true' || req.query.force === '1';

    // 1. Fetch Master Infrastructure Configs & Core DB Metadata
    const [masterHost, storageConfig, totalTenants, activeTenants] = await Promise.all([
      getOrCreateMasterHost(),
      getOrCreateStorageConfig(),
      Tenant.countDocuments(),
      Tenant.countDocuments({ status: 'ACTIVE' }),
    ]);

    const cleanEc2Ip = (masterHost.hostIp || '')
      .trim()
      .replace(/^https?:\/\//, '')
      .split(':')[0]
      .split('/')[0];
    const cleanS3Bucket = (storageConfig.bucketName || '').trim();
    const ec2CacheKey = `${cleanEc2Ip}:${masterHost.region || ''}`;
    const s3CacheKey = `${cleanS3Bucket}:${storageConfig.region || ''}:${storageConfig.accessKeyId || ''}`;

    const canUseCache =
      !forceProbe &&
      cloudProbeCache !== null &&
      Date.now() - cloudProbeCache.checkedAt < PROBE_CACHE_TTL_MS &&
      cloudProbeCache.ec2Key === ec2CacheKey &&
      cloudProbeCache.s3Key === s3CacheKey;

    let ec2Probe: LiveCloudProbeCache['ec2'];
    let s3Probe: LiveCloudProbeCache['s3'];

    if (canUseCache && cloudProbeCache) {
      ec2Probe = cloudProbeCache.ec2;
      s3Probe = cloudProbeCache.s3;
    } else {
      // Run REAL AWS EC2 & AWS S3 connectivity checks in parallel
      const [ec2Result, s3Result] = await Promise.all([
        // A. Live EC2 Validation (TCP Port 22 SSH + Port 3999 Host Runner Agent)
        (async (): Promise<LiveCloudProbeCache['ec2']> => {
          const isPlaceholderOrLocal =
            !cleanEc2Ip ||
            cleanEc2Ip === 'localhost' ||
            cleanEc2Ip === '127.0.0.1' ||
            cleanEc2Ip === '0.0.0.0';

          if (isPlaceholderOrLocal) {
            return {
              connected: false,
              metricsAvailable: false,
              latencyMs: null,
              errorReason: 'No live AWS EC2 Public IP configured. Add a running EC2 instance in Compute & Storage Resources.',
              remoteHost: null,
            };
          }

          const [sshPing, runnerMetrics] = await Promise.all([
            pingTcpPort(cleanEc2Ip, 22, 2200),
            fetchHostMetrics(cleanEc2Ip),
          ]);

          const runnerOnline = Boolean(runnerMetrics.host && runnerMetrics.host.isOnline);
          const connected = sshPing.reachable || runnerOnline;

          if (!connected) {
            return {
              connected: false,
              metricsAvailable: false,
              latencyMs: null,
              errorReason:
                sshPing.error ||
                `AWS EC2 host ${cleanEc2Ip} is unreachable on Port 22 & Runner :3999. Instance may be stopped, terminated, or blocked by Security Group.`,
              remoteHost: null,
            };
          }

          return {
            connected: true,
            metricsAvailable: runnerOnline,
            latencyMs: sshPing.reachable ? sshPing.latencyMs : null,
            sshBanner: sshPing.banner,
            errorReason: runnerOnline
              ? undefined
              : 'SSH Port 22 is connected, but the EC2 Metrics Runner Agent (:3999) is not responding.',
            remoteHost: runnerMetrics.host
              ? {
                  totalRamMb: runnerMetrics.host.totalRamMb,
                  usedRamMb: runnerMetrics.host.usedRamMb,
                  freeRamMb: runnerMetrics.host.freeRamMb,
                  ramUsagePercent: runnerMetrics.host.ramUsagePercent,
                  cpuUsagePercent: runnerMetrics.host.cpuUsagePercent,
                  loadAvg: runnerMetrics.host.loadAvg || [0, 0, 0],
                  cpuCount: runnerMetrics.host.cpuCount || 1,
                }
              : null,
          };
        })(),

        // B. Live AWS S3 Bucket Validation (Real HeadBucketCommand)
        (async (): Promise<LiveCloudProbeCache['s3']> => {
          const hasCreds =
            Boolean(cleanS3Bucket) &&
            Boolean(storageConfig.accessKeyId && storageConfig.accessKeyId.trim().length >= 8) &&
            Boolean(storageConfig.secretAccessKey && storageConfig.secretAccessKey.trim().length >= 8) &&
            storageConfig.accessKeyId.trim() !== 'your_access_key' &&
            storageConfig.secretAccessKey.trim() !== 'your_secret_key';

          if (!hasCreds) {
            return {
              connected: false,
              latencyMs: null,
              errorReason: 'AWS S3 credentials or bucket name are not configured.',
            };
          }

          const s3Test = await S3Service.testConnection({
            bucketName: cleanS3Bucket,
            region: storageConfig.region || process.env.AWS_REGION || 'ap-south-1',
            accessKeyId: storageConfig.accessKeyId,
            secretAccessKey: storageConfig.secretAccessKey,
          });

          if (!s3Test.success) {
            return {
              connected: false,
              latencyMs: null,
              errorReason: s3Test.message || `AWS S3 bucket "${cleanS3Bucket}" could not be reached.`,
            };
          }

          return {
            connected: true,
            latencyMs: s3Test.latencyMs ?? null,
          };
        })(),
      ]);

      ec2Probe = ec2Result;
      s3Probe = s3Result;

      cloudProbeCache = {
        checkedAt: Date.now(),
        ec2Key: ec2CacheKey,
        s3Key: s3CacheKey,
        ec2: ec2Probe,
        s3: s3Probe,
      };

      // Sync verified status back to DB silently so Admin Resources view stays honest too
      const desiredEc2Status = ec2Probe.connected ? 'active' : 'unreachable';
      if (masterHost.status !== desiredEc2Status) {
        masterHost.status = desiredEc2Status;
        masterHost.lastCheckedAt = new Date();
        masterHost.save().catch(() => {});
      }

      const desiredS3Status = s3Probe.connected ? 'connected' : 'error';
      if (storageConfig.status !== desiredS3Status || storageConfig.testMessage !== s3Probe.errorReason) {
        storageConfig.status = desiredS3Status;
        storageConfig.lastTestedAt = new Date();
        if (s3Probe.errorReason) storageConfig.testMessage = s3Probe.errorReason;
        storageConfig.save().catch(() => {});
      }
    }

    // 2. Fetch EC2 Container Workloads & S3 Object Aggregates (only used when connected)
    const s3ObjectFilter: Record<string, any> = {
      storageProvider: 'AWS_S3',
      ...(cleanS3Bucket ? { s3Bucket: cleanS3Bucket } : {}),
    };

    const [
      totalInstances,
      runningInstances,
      stoppedInstances,
      hostedInstances,
      totalStorageObjects,
      storageAgg,
      categoryAgg,
      recentUploads,
    ] = await Promise.all([
      ec2Probe.connected ? ComputeInstance.countDocuments({ status: { $ne: 'terminated' } }) : Promise.resolve(0),
      ec2Probe.connected ? ComputeInstance.countDocuments({ status: 'running' }) : Promise.resolve(0),
      ec2Probe.connected ? ComputeInstance.countDocuments({ status: 'stopped' }) : Promise.resolve(0),
      ec2Probe.connected
        ? ComputeInstance.find({ status: { $ne: 'terminated' } })
            .populate('tenantId', 'name subdomain')
            .sort({ updatedAt: -1 })
            .limit(15)
            .lean()
        : Promise.resolve([]),
      s3Probe.connected ? StorageObject.countDocuments(s3ObjectFilter) : Promise.resolve(0),
      s3Probe.connected
        ? StorageObject.aggregate([
            { $match: s3ObjectFilter },
            {
              $group: {
                _id: null,
                totalBytes: { $sum: '$fileSizeBytes' },
                aiAnalyzedCount: {
                  $sum: { $cond: [{ $ifNull: ['$aiAnalysis.analyzedAt', false] }, 1, 0] },
                },
              },
            },
          ])
        : Promise.resolve([]),
      s3Probe.connected
        ? StorageObject.aggregate([
            { $match: s3ObjectFilter },
            {
              $group: {
                _id: '$category',
                count: { $sum: 1 },
                bytes: { $sum: '$fileSizeBytes' },
              },
            },
          ])
        : Promise.resolve([]),
      s3Probe.connected
        ? StorageObject.find(s3ObjectFilter)
            .populate('tenantId', 'name')
            .select('originalName category fileSizeMB storageProvider createdAt')
            .sort({ createdAt: -1 })
            .limit(6)
            .lean()
        : Promise.resolve([]),
    ]);

    // 3. Measure Live Redis Latency
    let redisStatus: 'connected' | 'degraded' | 'offline' = 'offline';
    let redisLatencyMs: number | null = null;
    let redisKeyCount = 0;
    const redisClient = getRedisClient();
    if (redisClient && isRedisActive()) {
      try {
        const rStart = Date.now();
        await redisClient.ping();
        redisLatencyMs = Date.now() - rStart;
        redisStatus = 'connected';
        try {
          redisKeyCount = await redisClient.dbsize();
        } catch {
          // ignore if restricted
        }
      } catch {
        redisStatus = 'degraded';
      }
    }

    // 4. Measure Live MongoDB Ping Latency
    let mongoLatencyMs: number | null = null;
    const mongoReady = mongoose.connection.readyState === 1;
    if (mongoReady && mongoose.connection.db) {
      try {
        const mStart = Date.now();
        await mongoose.connection.db.admin().ping();
        mongoLatencyMs = Date.now() - mStart;
      } catch {
        mongoLatencyMs = null;
      }
    }

    // 5. Real Remote EC2 Hardware Telemetry (NEVER local Windows PC metrics)
    const remoteHost = ec2Probe.remoteHost;
    const cpuCores = ec2Probe.connected && remoteHost ? remoteHost.cpuCount : 0;
    const cpuUsagePercent = ec2Probe.connected && remoteHost ? Math.round(remoteHost.cpuUsagePercent) : 0;
    const loadAvg = ec2Probe.connected && remoteHost ? remoteHost.loadAvg.map((v) => Number(v.toFixed(2))) : [0, 0, 0];
    const totalRamGB = ec2Probe.connected && remoteHost ? Number((remoteHost.totalRamMb / 1024).toFixed(2)) : 0;
    const usedRamGB = ec2Probe.connected && remoteHost ? Number((remoteHost.usedRamMb / 1024).toFixed(2)) : 0;
    const freeRamGB = ec2Probe.connected && remoteHost ? Number((remoteHost.freeRamMb / 1024).toFixed(2)) : 0;
    const ramUsagePercent = ec2Probe.connected && remoteHost ? Math.round(remoteHost.ramUsagePercent) : 0;

    // Local Node.js API Server Stats (strictly separated from EC2)
    const nodeMem = process.memoryUsage();
    const nodeHeapUsedMB = Number((nodeMem.heapUsed / (1024 * 1024)).toFixed(1));
    const nodeRssMB = Number((nodeMem.rss / (1024 * 1024)).toFixed(1));

    // Calculate total allocated vCPU & RAM across running containers (only if EC2 connected)
    let allocatedVcpu = 0;
    let allocatedRamGb = 0;
    if (ec2Probe.connected) {
      for (const inst of hostedInstances) {
        if (inst.status === 'running') {
          allocatedVcpu += inst.vCpu || 0.5;
          allocatedRamGb += inst.ramGb || 0.5;
        }
      }
    }

    // 6. Compute Live AWS S3 Bucket Telemetry (strictly gated on s3Probe.connected)
    const totalStorageBytes = s3Probe.connected && storageAgg.length > 0 ? storageAgg[0].totalBytes : 0;
    const aiAnalyzedCount = s3Probe.connected && storageAgg.length > 0 ? storageAgg[0].aiAnalyzedCount : 0;
    const totalStorageMB = Number((totalStorageBytes / (1024 * 1024)).toFixed(2));
    const totalStorageGB = Number((totalStorageBytes / (1024 ** 3)).toFixed(4));
    const bucketQuotaGB = 50;
    const bucketUsagePercent = s3Probe.connected
      ? Number(Math.min(100, (totalStorageMB / (bucketQuotaGB * 1024)) * 100).toFixed(2))
      : 0;

    const categoriesMap: Record<string, { count: number; mb: number; bytes: number }> = {
      dataset: { count: 0, mb: 0, bytes: 0 },
      document: { count: 0, mb: 0, bytes: 0 },
      code: { count: 0, mb: 0, bytes: 0 },
      media: { count: 0, mb: 0, bytes: 0 },
    };

    if (s3Probe.connected) {
      for (const cat of categoryAgg) {
        const rawKey = String(cat._id || 'document').toLowerCase();
        const mappedKey =
          rawKey === 'image' || rawKey === 'video' || rawKey === 'audio' || rawKey === 'media'
            ? 'media'
            : categoriesMap[rawKey]
            ? rawKey
            : 'document';
        categoriesMap[mappedKey].count += cat.count || 0;
        categoriesMap[mappedKey].bytes += cat.bytes || 0;
        categoriesMap[mappedKey].mb = Number((categoriesMap[mappedKey].bytes / (1024 * 1024)).toFixed(2));
      }
    }

    // 7. Build Live Activity / Telemetry Event Feed (honest status!)
    const liveEvents: Array<{
      id: string;
      timestamp: string;
      service: string;
      level: 'healthy' | 'info' | 'warn';
      message: string;
    }> = [];

    liveEvents.push({
      id: `evt-api-${Date.now()}`,
      timestamp: new Date().toISOString(),
      service: 'API Gateway',
      level: 'healthy',
      message: `Live cloud validation completed in ${Date.now() - startTime}ms (Node ${process.version})`,
    });

    if (ec2Probe.connected) {
      liveEvents.push({
        id: `evt-ec2-live-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'AWS EC2',
        level: 'healthy',
        message: `Connected to ${cleanEc2Ip} (${masterHost.region || 'ap-south-1'})${
          ec2Probe.latencyMs !== null ? ` • SSH RTT ${ec2Probe.latencyMs}ms` : ''
        }`,
      });
    } else {
      liveEvents.push({
        id: `evt-ec2-offline-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'AWS EC2',
        level: 'warn',
        message: `Disconnected — ${ec2Probe.errorReason || `Host ${cleanEc2Ip || 'unconfigured'} is unreachable`}`,
      });
    }

    if (s3Probe.connected) {
      liveEvents.push({
        id: `evt-s3-live-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'AWS S3 Bucket',
        level: 'healthy',
        message: `Connected to s3://${cleanS3Bucket} (${storageConfig.region || 'ap-south-1'})${
          s3Probe.latencyMs !== null ? ` • HeadBucket ${s3Probe.latencyMs}ms` : ''
        }`,
      });
    } else {
      liveEvents.push({
        id: `evt-s3-offline-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'AWS S3 Bucket',
        level: 'warn',
        message: `Disconnected — ${s3Probe.errorReason || 'Bucket not reachable or credentials missing'}`,
      });
    }

    if (redisStatus === 'connected') {
      liveEvents.push({
        id: `evt-redis-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'Cloud Redis',
        level: 'healthy',
        message: `PING responded in ${redisLatencyMs ?? '<1'}ms • ${redisKeyCount} active cache keys in RAM`,
      });
    } else {
      liveEvents.push({
        id: `evt-redis-warn-${Date.now()}`,
        timestamp: new Date().toISOString(),
        service: 'Cloud Redis',
        level: 'warn',
        message: 'Redis cache disconnected — operating on automatic MongoDB fallback mode',
      });
    }

    if (s3Probe.connected) {
      for (const up of recentUploads) {
        liveEvents.push({
          id: `evt-s3-${up._id}`,
          timestamp: up.createdAt ? new Date(up.createdAt).toISOString() : new Date().toISOString(),
          service: 'AWS S3 Bucket',
          level: 'info',
          message: `Object "${up.originalName}" (${up.fileSizeMB} MB • ${up.category}) stored by ${(up.tenantId as any)?.name || 'Tenant'}`,
        });
      }
    }

    if (ec2Probe.connected) {
      for (const inst of hostedInstances.slice(0, 4)) {
        liveEvents.push({
          id: `evt-ec2-${inst._id}`,
          timestamp: inst.updatedAt ? new Date(inst.updatedAt).toISOString() : new Date().toISOString(),
          service: 'EC2 Compute',
          level: inst.status === 'running' ? 'healthy' : 'info',
          message: `Container "${inst.name}" (${inst.template}) on port :${inst.port} is ${String(inst.status).toUpperCase()}`,
        });
      }
    }

    liveEvents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const disconnectedResources: string[] = [];
    if (!ec2Probe.connected) disconnectedResources.push('AWS EC2');
    if (!s3Probe.connected) disconnectedResources.push('AWS S3');
    if (!mongoReady) disconnectedResources.push('MongoDB');

    const overallStatus: 'HEALTHY' | 'DEGRADED' | 'OFFLINE' = !mongoReady
      ? 'OFFLINE'
      : ec2Probe.connected && s3Probe.connected
      ? 'HEALTHY'
      : 'DEGRADED';

    res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      overallStatus,
      disconnectedResources,
      responseTimeMs: Date.now() - startTime,
      apiServer: {
        nodeVersion: process.version,
        platform: `${os.platform()} (${os.arch()})`,
        processUptimeSeconds: Math.floor(process.uptime()),
        nodeHeapUsedMB,
        nodeRssMB,
      },
      ec2: {
        connected: ec2Probe.connected,
        metricsAvailable: ec2Probe.metricsAvailable,
        latencyMs: ec2Probe.latencyMs,
        sshBanner: ec2Probe.sshBanner,
        errorReason: ec2Probe.errorReason,
        label: masterHost.label || 'Primary AWS EC2 Host Node',
        hostIp: cleanEc2Ip || 'Not Configured',
        region: masterHost.region || 'ap-south-1',
        status: ec2Probe.connected ? 'active' : 'disconnected',
        basePort: masterHost.basePort || 3000,
        sshUsername: masterHost.sshUsername || 'ubuntu',
        hasSshKey: !!masterHost.sshKey,
        lastCheckedAt: new Date().toISOString(),
        cpuCores,
        cpuModel: ec2Probe.connected ? (ec2Probe.metricsAvailable ? 'AWS EC2 Linux vCPU' : 'SSH Verified (Runner Offline)') : 'Not Connected',
        cpuUsagePercent,
        loadAvg,
        totalRamGB,
        usedRamGB,
        freeRamGB,
        ramUsagePercent,
        nodeHeapUsedMB,
        nodeRssMB,
        processUptimeSeconds: Math.floor(process.uptime()),
        osUptimeSeconds: Math.floor(os.uptime()),
        platform: ec2Probe.connected ? 'Linux (AWS EC2)' : 'Disconnected',
        totalInstances,
        runningInstances,
        stoppedInstances,
        allocatedVcpu: Number(allocatedVcpu.toFixed(1)),
        allocatedRamGb: Number(allocatedRamGb.toFixed(1)),
        instances: ec2Probe.connected
          ? hostedInstances.map((inst: any) => ({
              _id: inst._id,
              name: inst.name,
              template: inst.template,
              port: inst.port,
              status: inst.status,
              vCpu: inst.vCpu,
              ramGb: inst.ramGb,
              publicEndpoint: inst.publicEndpoint,
              tenantName: inst.tenantId?.name || 'Workspace',
              updatedAt: inst.updatedAt,
            }))
          : [],
      },
      s3: {
        connected: s3Probe.connected,
        latencyMs: s3Probe.latencyMs,
        errorReason: s3Probe.errorReason,
        provider: storageConfig.provider || 'AWS_S3',
        bucketName: cleanS3Bucket || 'Not Configured',
        region: storageConfig.region || process.env.AWS_REGION || 'ap-south-1',
        status: s3Probe.connected ? 'connected' : 'disconnected',
        encryption: 'AWS SSE-S3 (AES-256)',
        lastTestedAt: new Date().toISOString(),
        testMessage: s3Probe.errorReason || storageConfig.testMessage,
        totalObjects: totalStorageObjects,
        aiAnalyzedCount,
        totalBytes: totalStorageBytes,
        totalMB: totalStorageMB,
        totalGB: totalStorageGB,
        quotaLimitGB: bucketQuotaGB,
        usagePercent: bucketUsagePercent,
        categories: categoriesMap,
      },
      services: [
        {
          id: 'ec2',
          name: 'AWS EC2 Compute Host',
          status: ec2Probe.connected ? 'operational' : 'offline',
          detail: ec2Probe.connected
            ? `${cleanEc2Ip} • ${masterHost.region || 'ap-south-1'}`
            : `${cleanEc2Ip || 'No Host IP'} • Unreachable`,
          metric: ec2Probe.connected
            ? ec2Probe.latencyMs !== null
              ? `${ec2Probe.latencyMs}ms SSH • ${runningInstances} apps`
              : `${runningInstances} active containers`
            : 'Not Connected',
        },
        {
          id: 's3',
          name: 'AWS S3 Cloud Bucket',
          status: s3Probe.connected ? 'operational' : 'offline',
          detail: s3Probe.connected
            ? `${cleanS3Bucket} • ${storageConfig.region || 'ap-south-1'}`
            : `${cleanS3Bucket || 'No Bucket'} • Disconnected`,
          metric: s3Probe.connected
            ? `${totalStorageObjects} objects (${totalStorageMB} MB)`
            : 'Not Connected',
        },
        {
          id: 'mongodb',
          name: 'MongoDB Atlas Cluster',
          status: mongoReady ? 'operational' : 'offline',
          detail: `Multi-Tenant DB • ${activeTenants}/${totalTenants} tenants active`,
          metric: mongoLatencyMs !== null ? `${mongoLatencyMs}ms ping` : 'Connected',
        },
        {
          id: 'redis',
          name: 'Cloud Redis Cache',
          status: redisStatus === 'connected' ? 'operational' : 'degraded',
          detail: redisStatus === 'connected' ? `In-Memory Quota Engine • ${redisKeyCount} keys` : 'Fallback to DB active',
          metric: redisLatencyMs !== null ? `${redisLatencyMs}ms ping` : 'Fallback',
        },
        {
          id: 'gemini',
          name: 'Google Gemini AI Gateway',
          status: process.env.GEMINI_API_KEY ? 'operational' : 'degraded',
          detail: 'Gemini 2.0 Flash + Waterfall Cascade',
          metric: process.env.GEMINI_API_KEY ? `${aiAnalyzedCount} docs analyzed` : 'Key Missing',
        },
        {
          id: 'api',
          name: 'Node.js API & Express',
          status: 'operational',
          detail: `Node ${process.version} • Heap ${nodeHeapUsedMB} MB`,
          metric: `${Math.floor(process.uptime() / 60)}m uptime`,
        },
      ],
      liveEvents: liveEvents.slice(0, 12),
    });
  } catch (error: any) {
    console.error('Error fetching admin system health:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch live system health metrics',
    });
  }
};

/**
 * 13. Maintenance Action: Flush Redis Cache
 * POST /api/v1/admin/system-health/flush-cache
 */
export const flushAdminRedisCache = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const client = getRedisClient();
    if (!client || !isRedisActive()) {
      res.status(200).json({
        success: true,
        message: 'Redis is not currently connected (running in DB fallback mode). No cache to flush.',
      });
      return;
    }
    await client.flushdb();
    res.status(200).json({
      success: true,
      message: 'Cloud Redis cache flushed successfully. All tenant quotas will re-sync on next request.',
    });
  } catch (error: any) {
    console.error('Error flushing Redis cache:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to flush Redis cache',
    });
  }
};

