import { Injectable, Logger, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GeminiPricingService } from './gemini-pricing.service';
import { PartsPriceScraperService } from './parts-price-scraper.service';
import { PartTag, RepairAction, DamageSeverity } from '@prisma/client';

@Injectable()
export class RepairCostService {
  private readonly logger = new Logger(RepairCostService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly geminiPricing: GeminiPricingService,
    private readonly partsPriceScraper: PartsPriceScraperService,
  ) {}

  async generateReport(userId: string, incidentId?: string, assessmentIds?: string[]) {
    const whereClause: any = { userId };

    if (Array.isArray(assessmentIds) && assessmentIds.length > 0) {
      whereClause.id = { in: assessmentIds };
    } else if (typeof incidentId === 'string' && incidentId.trim() !== '') {
      whereClause.incidentId = incidentId;
    } else {
      whereClause.incidentId = null;
      // Fetch only recent assessments from current active session (last 10 minutes)
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      whereClause.createdAt = { gte: tenMinutesAgo };
    }

    // 1. Fetch damage assessments matching search criteria
    const assessments = await this.prisma.damageAssessment.findMany({
      where: whereClause,
      include: { vehicle: true },
      orderBy: { createdAt: 'desc' },
    });

    if (assessments.length === 0) {
      throw new BadRequestException('No damage assessments found for this session. Please perform a damage assessment first.');
    }

    // 2. Fetch associated vehicle or resolve a registered one
    let vehicle = assessments.find((a) => a.vehicle)?.vehicle;
    if (!vehicle) {
      vehicle = await this.prisma.vehicle.findFirst({
        where: { userId, isPrimary: true },
      });
      if (!vehicle) {
        vehicle = await this.prisma.vehicle.findFirst({
          where: { userId },
        });
      }
    }

    // Dynamic fallback defaults if no vehicle is registered
    const make = vehicle?.make || 'Toyota';
    const model = vehicle?.model || 'Corolla';
    const year = vehicle?.year || 2018;

    // Deduplicate assessments by partTag (keeping the latest scan per partTag if duplicate scans occurred)
    const uniqueAssessmentsMap = new Map<string, typeof assessments[0]>();
    for (const assessment of assessments) {
      const key = `${assessment.partTag}`;
      if (!uniqueAssessmentsMap.has(key)) {
        uniqueAssessmentsMap.set(key, assessment);
      }
    }
    const targetAssessments = Array.from(uniqueAssessmentsMap.values());

    const lineItems: any[] = [];
    let totalMinCostPkr = 0;
    let totalMaxCostPkr = 0;

    // 1. Pre-process assessments to determine Repair vs Replace actions & labor costs
    const itemsToProcess = await Promise.all(
      targetAssessments.map(async (assessment) => {
        let action: RepairAction = RepairAction.repair;

        if (assessment.predictedDamageType === 'glass_shatter' || assessment.predictedDamageType === 'tire_flat') {
          action = RepairAction.replace;
        } else if (assessment.derivedSeverity === DamageSeverity.severe) {
          action = RepairAction.replace;
        } else {
          action = RepairAction.repair;
        }

        const laborRate = await this.prisma.laborCostRate.findUnique({
          where: {
            partTag_action: {
              partTag: assessment.partTag,
              action,
            },
          },
        });

        const effectiveLaborRate = laborRate || {
          id: 'default',
          partTag: assessment.partTag,
          action,
          minCostPkr: action === RepairAction.repair ? 3500 : 1500,
          maxCostPkr: action === RepairAction.repair ? 8500 : 3500,
        };

        return {
          assessment,
          action,
          effectiveLaborRate,
        };
      }),
    );

    // 2. Identify all replacement parts that need pricing
    const partsNeedingPrice = itemsToProcess.filter((item) => item.action === RepairAction.replace);
    const uncachedItems: Array<{ partTag: PartTag; action: 'repair' | 'replace' }> = [];
    const priceLookup: Record<string, { min: number; max: number; source: string }> = {};

    for (const item of partsNeedingPrice) {
      const cached = await this.prisma.partsPriceCache.findUnique({
        where: {
          vehicleMake_vehicleModel_vehicleYear_partTag_action: {
            vehicleMake: make,
            vehicleModel: model,
            vehicleYear: year,
            partTag: item.assessment.partTag,
            action: item.action,
          },
        },
      });

      if (cached) {
        priceLookup[item.assessment.partTag] = {
          min: cached.minPricePkr,
          max: cached.maxPricePkr,
          source: cached.source,
        };
      } else {
        uncachedItems.push({
          partTag: item.assessment.partTag,
          action: 'replace',
        });
      }
    }

    // 3. If there are uncached replacement parts, execute EXACTLY ONE Gemini batch call for all of them
    if (uncachedItems.length > 0) {
      try {
        const batchResult = await this.geminiPricing.estimateBatchPartsPrice(
          make,
          model,
          year,
          uncachedItems,
        );

        for (const uncached of uncachedItems) {
          const est = batchResult[uncached.partTag];
          if (est) {
            const aiSource = est.source || 'ai_estimation';
            priceLookup[uncached.partTag] = {
              min: est.minPricePkr,
              max: est.maxPricePkr,
              source: aiSource,
            };

            await this.prisma.partsPriceCache
              .upsert({
                where: {
                  vehicleMake_vehicleModel_vehicleYear_partTag_action: {
                    vehicleMake: make,
                    vehicleModel: model,
                    vehicleYear: year,
                    partTag: uncached.partTag,
                    action: RepairAction.replace,
                  },
                },
                create: {
                  vehicleMake: make,
                  vehicleModel: model,
                  vehicleYear: year,
                  partTag: uncached.partTag,
                  action: RepairAction.replace,
                  minPricePkr: est.minPricePkr,
                  maxPricePkr: est.maxPricePkr,
                  source: aiSource,
                },
                update: {
                  minPricePkr: est.minPricePkr,
                  maxPricePkr: est.maxPricePkr,
                  source: aiSource,
                },
              })
              .catch((err) => {
                this.logger.warn(`Failed to write AI batch result to parts price cache: ${err.message}`);
              });
          }
        }
      } catch (geminiErr: any) {
        this.logger.warn(`Gemini batch pricing failed: ${geminiErr.message}. Falling back to live scrapers.`);
      }

      // 3.5. Fallback Tier 2: For any replacement parts not resolved by Gemini, query marketplace scrapers (PakWheels / OLX)
      const stillUnresolved = uncachedItems.filter((item) => !priceLookup[item.partTag]);
      for (const unresolved of stillUnresolved) {
        try {
          const scrapeResult = await this.partsPriceScraper.scrapeMarketplacePrice(
            make,
            model,
            unresolved.partTag,
            'replace',
          );

          if (scrapeResult) {
            priceLookup[unresolved.partTag] = {
              min: scrapeResult.minPricePkr,
              max: scrapeResult.maxPricePkr,
              source: scrapeResult.source,
            };

            await this.prisma.partsPriceCache
              .upsert({
                where: {
                  vehicleMake_vehicleModel_vehicleYear_partTag_action: {
                    vehicleMake: make,
                    vehicleModel: model,
                    vehicleYear: year,
                    partTag: unresolved.partTag,
                    action: RepairAction.replace,
                  },
                },
                create: {
                  vehicleMake: make,
                  vehicleModel: model,
                  vehicleYear: year,
                  partTag: unresolved.partTag,
                  action: RepairAction.replace,
                  minPricePkr: scrapeResult.minPricePkr,
                  maxPricePkr: scrapeResult.maxPricePkr,
                  source: scrapeResult.source,
                },
                update: {
                  minPricePkr: scrapeResult.minPricePkr,
                  maxPricePkr: scrapeResult.maxPricePkr,
                  source: scrapeResult.source,
                },
              })
              .catch((err) => {
                this.logger.warn(`Failed to write scraped result to parts price cache: ${err.message}`);
              });
          }
        } catch (scrapeErr: any) {
          this.logger.warn(
            `Marketplace scraping failed for ${unresolved.partTag}: ${scrapeErr.message}`,
          );
        }
      }
    }

    // 4. Construct report line items and calculate totals
    for (const item of itemsToProcess) {
      let partsMin = 0;
      let partsMax = 0;
      let partsSource = 'none_repaired';

      if (item.action === RepairAction.replace) {
        const found = priceLookup[item.assessment.partTag];
        if (found) {
          partsMin = found.min;
          partsMax = found.max;
          partsSource = found.source;
        } else {
          // Static safety net fallback
          const fallback = await this.prisma.fallbackPartsPrice.findUnique({
            where: {
              partTag_action: {
                partTag: item.assessment.partTag,
                action: item.action,
              },
            },
          });
          partsMin = fallback ? fallback.minPricePkr : 3000;
          partsMax = fallback ? fallback.maxPricePkr : 8000;
          partsSource = 'fallback_default';
        }
      }

      const minLineTotal = item.effectiveLaborRate.minCostPkr + partsMin;
      const maxLineTotal = item.effectiveLaborRate.maxCostPkr + partsMax;

      totalMinCostPkr += minLineTotal;
      totalMaxCostPkr += maxLineTotal;

      lineItems.push({
        partTag: item.assessment.partTag,
        damageType: item.assessment.predictedDamageType,
        action: item.action,
        laborCost: { min: item.effectiveLaborRate.minCostPkr, max: item.effectiveLaborRate.maxCostPkr },
        partsCost: { min: partsMin, max: partsMax },
        partsSource,
        lineTotal: { min: minLineTotal, max: maxLineTotal },
      });
    }

    // 3. Persist the final report
    const report = await this.prisma.repairCostReport.create({
      data: {
        userId,
        incidentId,
        vehicleId: vehicle?.id || null,
        totalMinCostPkr,
        totalMaxCostPkr,
        lineItems,
      },
    });

    return report;
  }

  async getReport(userId: string, id: string, userRole?: string) {
    const report = await this.prisma.repairCostReport.findUnique({
      where: { id },
      include: { vehicle: true },
    });

    if (!report) {
      throw new NotFoundException('Repair cost report not found.');
    }

    if (userRole !== 'ADMIN' && report.userId !== userId) {
      throw new ForbiddenException('Forbidden access to this repair cost report.');
    }

    return report;
  }

  async getUserReports(userId: string) {
    return this.prisma.repairCostReport.findMany({
      where: { userId },
      include: { vehicle: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async deleteReport(userId: string, id: string, userRole?: string) {
    const report = await this.prisma.repairCostReport.findUnique({
      where: { id },
    });

    if (!report) {
      throw new NotFoundException('Repair cost report not found.');
    }

    if (userRole !== 'ADMIN' && report.userId !== userId) {
      throw new ForbiddenException('Forbidden access to this repair cost report.');
    }

    await this.prisma.repairCostReport.delete({
      where: { id },
    });

    return { success: true };
  }
}
