import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PartTag } from '@prisma/client';
import axios from 'axios';

export interface PartsPriceEstimate {
  minPricePkr: number;
  maxPricePkr: number;
}

@Injectable()
export class GeminiPricingService {
  private readonly logger = new Logger(GeminiPricingService.name);
  private readonly apiKey: string;

  constructor(private readonly configService: ConfigService) {
    this.apiKey = this.configService.get<string>('GEMINI_API_KEY') || '';
  }

  /**
   * Batches all damaged parts into a single Gemini prompt to estimate entire vehicle
   * repair/parts costs in EXACTLY ONE API call.
   */
  async estimateBatchPartsPrice(
    make: string,
    model: string,
    year: number,
    items: Array<{ partTag: string; action: 'repair' | 'replace' }>,
  ): Promise<Record<string, PartsPriceEstimate>> {
    const results: Record<string, PartsPriceEstimate> = {};
    if (!items || items.length === 0) return results;

    if (!this.apiKey) {
      this.logger.warn('GEMINI_API_KEY is not configured in environment.');
      return results;
    }

    const modelsToTry = [
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-flash-latest',
    ];

    const partsList = items
      .map(
        (item) =>
          `- ${item.partTag}: ${item.action === 'replace' ? 'Replacement spare part purchase' : 'Body repair / denting / paintwork'}`,
      )
      .join('\n');

    const formatSchema = items
      .map((item) => `  "${item.partTag}": { "min_price_pkr": <number>, "max_price_pkr": <number> }`)
      .join(',\n');

    const prompt = `You are an expert Pakistani automotive repair and parts pricing consultant.
Vehicle: ${year} ${make} ${model} (used in Pakistan).
Please provide realistic market price ranges in PKR (Pakistani Rupees) for each of the following components/repairs (consider quality OEM and aftermarket parts available on the Pakistani market like Montgomery Road, Sultan da Khoo, or Bilal Gunj):
${partsList}

Respond strictly with valid JSON only in this exact format:
{
${formatSchema}
}`;

    for (const modelName of modelsToTry) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${this.apiKey}`;
        const response = await axios.post(
          url,
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 1000,
              responseMimeType: 'application/json',
            },
          },
          { timeout: 12000 },
        );

        const rawText = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          for (const item of items) {
            const entry = parsed[item.partTag];
            if (entry && typeof entry.min_price_pkr === 'number' && typeof entry.max_price_pkr === 'number') {
              results[item.partTag] = {
                minPricePkr: Math.round(entry.min_price_pkr),
                maxPricePkr: Math.round(entry.max_price_pkr),
              };
            }
          }
          if (Object.keys(results).length > 0) {
            this.logger.log(
              `✅ [Gemini AI Batch SUCCESS] (${modelName}) estimated ${Object.keys(results).length} parts in 1 single API call for ${year} ${make} ${model}`,
            );
            return results;
          }
        }
      } catch (err: any) {
        this.logger.warn(`Gemini batch pricing attempt failed with model ${modelName}: ${err.message}`);
      }
    }

    this.logger.error(`Gemini batch pricing service failed across all models.`);
    return results;
  }

  async estimatePartsPrice(
    make: string,
    model: string,
    year: number,
    partTag: PartTag,
    action: 'repair' | 'replace',
  ): Promise<PartsPriceEstimate | null> {
    const batch = await this.estimateBatchPartsPrice(make, model, year, [{ partTag, action }]);
    return batch[partTag] || null;
  }
}
