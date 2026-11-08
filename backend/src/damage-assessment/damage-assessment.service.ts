import { Injectable, Logger, HttpException, HttpStatus, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UploadService } from '../upload/upload.service';
import { ConfigService } from '@nestjs/config';
import { CreateAssessmentDto } from './dto/create-assessment.dto';
import { PartTag, DamageType } from '@prisma/client';
import axios from 'axios';
import * as FormData from 'form-data';

function normalizeDamageType(rawType?: string): DamageType {
  const clean = (rawType || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (clean === 'shattered_glass' || clean === 'glass_shatter' || clean === 'glass') {
    return DamageType.glass_shatter;
  }
  if (clean === 'broken_lamp' || clean === 'lamp_broken' || clean === 'lamp' || clean === 'headlight') {
    return DamageType.lamp_broken;
  }
  if (clean === 'flat_tire' || clean === 'tire_flat' || clean === 'tire') {
    return DamageType.tire_flat;
  }
  if (clean === 'scratch' || clean === 'scratches') {
    return DamageType.scratch;
  }
  if (clean === 'crack' || clean === 'cracks') {
    return DamageType.crack;
  }
  if (clean === 'dent' || clean === 'dents') {
    return DamageType.dent;
  }
  return DamageType.dent;
}

@Injectable()
export class DamageAssessmentService {
  private readonly logger = new Logger(DamageAssessmentService.name);
  private readonly fastApiUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadService: UploadService,
    private readonly configService: ConfigService,
  ) {
    this.fastApiUrl = this.configService.get<string>('FASTAPI_API_URL') || 'http://localhost:8000';
  }

  async createAssessment(
    userId: string,
    file: Express.Multer.File,
    dto: CreateAssessmentDto,
  ) {
    // 1. Upload photo to local storage (or Cloudinary if configured)
    const photoUrl = await this.uploadService.uploadDamagePhoto(file);

    // 2. Prepare FormData to send to the FastAPI microservice
    const formData = new FormData();
    formData.append('file', file.buffer, {
      filename: file.originalname,
      contentType: file.mimetype,
    });

    let predictData;
    try {
      // 3. Request classification from FastAPI
      const response = await axios.post(`${this.fastApiUrl}/predict`, formData, {
        headers: {
          ...formData.getHeaders(),
        },
        timeout: 60000, // 60 seconds timeout for PyTorch YOLO inference & cold starts
      });
      predictData = response.data;
    } catch (err: any) {
      // 3b. Handle 400 rejection from FastAPI (Car-Verification Gate Rejection)
      if (err.response && err.response.status === 400) {
        const detail = err.response.data?.detail || err.response.data?.message;
        this.logger.warn(`FastAPI Car Verification Gate rejected photo: ${detail}`);
        throw new BadRequestException(detail || "This doesn't appear to be a photo of a car or car part.");
      }

      this.logger.error(`Failed to connect to FastAPI microservice at ${this.fastApiUrl}/predict: ${err.message}`);
      throw new ServiceUnavailableException('Damage assessment inference service is temporarily unavailable.');
    }

    // 4. Save metadata in PostgreSQL database using Prisma (only reached if photo was verified as a car)
    try {
      // Auto-detect part tag from YOLO car parts model if not manually chosen by user
      const candidateTag = dto.partTag || predictData.detected_part;
      const validPartTag = candidateTag && Object.values(PartTag).includes(candidateTag as PartTag)
        ? (candidateTag as PartTag)
        : PartTag.other;

      const primaryDamageType = normalizeDamageType(predictData.damage_type);

      const primaryAssessment = await this.prisma.damageAssessment.create({
        data: {
          userId,
          vehicleId: dto.vehicleId || null,
          incidentId: dto.incidentId || null,
          photoUrl,
          predictedDamageType: primaryDamageType,
          confidenceScore: predictData.confidence,
          derivedSeverity: predictData.severity,
          inferenceTimeMs: predictData.inference_time_ms || null,
          modelVersion: 'cardd_v1',
          partTag: validPartTag,
        },
      });

      const assessmentIds = [primaryAssessment.id];

      // Multi-part persistence: If multiple distinct damaged parts were detected on the vehicle,
      // create linked assessment entries for each secondary damaged part so that:
      // 1) History logs every affected panel
      // 2) Repair Cost estimation accounts for all damaged parts on the car
      const damagedParts = Array.isArray(predictData.damaged_parts) ? predictData.damaged_parts : [];
      const secondaryDamagedParts = damagedParts.filter((dp: any) => dp.part_tag !== validPartTag);

      for (const part of secondaryDamagedParts) {
        const secTag = Object.values(PartTag).includes(part.part_tag as PartTag)
          ? (part.part_tag as PartTag)
          : PartTag.other;

        try {
          const secDamageType = normalizeDamageType(part.damage_type);
          const secAssessment = await this.prisma.damageAssessment.create({
            data: {
              userId,
              vehicleId: dto.vehicleId || null,
              incidentId: dto.incidentId || null,
              photoUrl,
              predictedDamageType: secDamageType,
              confidenceScore: part.confidence || 0.5,
              derivedSeverity: part.severity || 'moderate',
              inferenceTimeMs: predictData.inference_time_ms || null,
              modelVersion: 'cardd_v1',
              partTag: secTag,
            },
          });
          assessmentIds.push(secAssessment.id);
        } catch (secErr: any) {
          this.logger.warn(`Failed to create secondary assessment for part ${part.part_tag}: ${secErr.message}`);
        }
      }

      return {
        ...primaryAssessment,
        allScores: predictData.all_scores,
        lowConfidenceWarning: predictData.low_confidence_warning ?? false,
        detectedPart: validPartTag,
        detectedPartLabel: predictData.detected_part_label,
        damagedParts: predictData.damaged_parts || [],
        totalDamagedPartsCount: predictData.total_damaged_parts_count || (damagedParts.length || 1),
        createdAssessmentIds: assessmentIds,
        detectedParts: predictData.detected_parts || [],
        detections: predictData.detections || [],
      };
    } catch (err: any) {
      this.logger.error(`Database save failed for damage assessment: ${err.message}`);
      throw new HttpException('Failed to save damage assessment record.', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  async getHistory(userId: string, page = 1, limit = 10) {
    const skip = (page - 1) * limit;

    const [assessments, total] = await Promise.all([
      this.prisma.damageAssessment.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.damageAssessment.count({
        where: { userId },
      }),
    ]);

    return {
      data: assessments,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getAssessmentDetail(userId: string, id: string) {
    const assessment = await this.prisma.damageAssessment.findUnique({
      where: { id },
    });

    if (!assessment) {
      throw new HttpException('Damage assessment not found.', HttpStatus.NOT_FOUND);
    }

    if (assessment.userId !== userId) {
      throw new HttpException('Forbidden access to this damage assessment.', HttpStatus.FORBIDDEN);
    }

    return assessment;
  }

  async deleteAssessment(userId: string, id: string) {
    const assessment = await this.prisma.damageAssessment.findUnique({
      where: { id },
    });

    if (!assessment) {
      throw new HttpException('Damage assessment not found.', HttpStatus.NOT_FOUND);
    }

    if (assessment.userId !== userId) {
      throw new HttpException('Forbidden access to this damage assessment.', HttpStatus.FORBIDDEN);
    }

    await this.prisma.damageAssessment.delete({
      where: { id },
    });

    return { success: true };
  }
}
