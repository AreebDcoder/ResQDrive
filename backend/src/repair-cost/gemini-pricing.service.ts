import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PartTag } from '@prisma/client';
import axios from 'axios';

export interface PartsPriceEstimate {
  minPricePkr: number;
  maxPricePkr: number;
  source?: string;
}

@Injectable()
export class GeminiPricingService {
  private readonly logger = new Logger(GeminiPricingService.name);
  private readonly groqApiKey: string;
  private readonly geminiApiKey: string;

  constructor(private readonly configService: ConfigService) {
    const rawGroq = this.configService.get<string>('GROQ_API_KEY') || '';
    const rawGemini = this.configService.get<string>('GEMINI_API_KEY') || '';

    // Auto-detect key provider based on key format:
    // GroqCloud API keys always begin with "gsk_"
    // Google Gemini API keys typically begin with "AIza"
    if (rawGemini.startsWith('gsk_')) {
      this.groqApiKey = rawGemini;
      this.geminiApiKey = '';
    } else if (rawGroq.startsWith('gsk_')) {
      this.groqApiKey = rawGroq;
      this.geminiApiKey = rawGemini;
    } else {
      this.groqApiKey = rawGroq;
      this.geminiApiKey = rawGemini;
    }

    if (this.groqApiKey) {
      this.logger.log(`Initialized AI pricing with Groq as primary engine.`);
    } else if (this.geminiApiKey) {
      this.logger.log(`Initialized AI pricing with Google Gemini engine.`);
    } else {
      this.logger.warn(`No AI API key (GROQ_API_KEY or GEMINI_API_KEY) found in environment.`);
    }
  }

  /**
   * Batches all damaged parts into a single prompt to estimate entire vehicle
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

    if (!this.groqApiKey && !this.geminiApiKey) {
      this.logger.warn('Neither GROQ_API_KEY nor GEMINI_API_KEY is configured in environment.');
      return results;
    }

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

    // ── TIER 1: Groq AI Inference (Primary High-Speed LPU Engine) ──
    if (this.groqApiKey) {
      const groqModels = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
      for (const groqModel of groqModels) {
        try {
          const response = await axios.post(
            'https://api.groq.com/openai/v1/chat/completions',
            {
              model: groqModel,
              messages: [
                {
                  role: 'system',
                  content:
                    'You are an expert Pakistani automotive repair and parts pricing consultant. Always respond strictly in valid raw JSON matching the requested schema. Do not include markdown code fences or conversational text.',
                },
                { role: 'user', content: prompt },
              ],
              response_format: { type: 'json_object' },
              temperature: 0.1,
            },
            {
              headers: {
                Authorization: `Bearer ${this.groqApiKey}`,
                'Content-Type': 'application/json',
              },
              timeout: 12000,
            },
          );

          const rawText = response.data?.choices?.[0]?.message?.content;
          if (rawText) {
            const parsed = JSON.parse(rawText);
            for (const item of items) {
              const entry = parsed[item.partTag];
              if (
                entry &&
                typeof entry.min_price_pkr === 'number' &&
                typeof entry.max_price_pkr === 'number'
              ) {
                results[item.partTag] = {
                  minPricePkr: Math.round(entry.min_price_pkr),
                  maxPricePkr: Math.round(entry.max_price_pkr),
                  source: 'groq_ai',
                };
              }
            }

            if (Object.keys(results).length > 0) {
              this.logger.log(
                `✅ [Groq AI Batch SUCCESS] (${groqModel}) estimated ${Object.keys(results).length} parts in 1 single API call for ${year} ${make} ${model}`,
              );
              return results;
            }
          }
        } catch (err: any) {
          const errMsg = err.response?.data?.error?.message || err.message;
          this.logger.warn(`Groq batch pricing attempt failed with model ${groqModel}: ${errMsg}`);
        }
      }
    }

    // ── TIER 2: Google Gemini AI Inference (Secondary / Fallback Engine) ──
    if (this.geminiApiKey) {
      const geminiModels = [
        'gemini-2.5-flash',
        'gemini-2.0-flash',
        'gemini-1.5-flash',
        'gemini-flash-latest',
      ];

      for (const modelName of geminiModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${this.geminiApiKey}`;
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
              if (
                entry &&
                typeof entry.min_price_pkr === 'number' &&
                typeof entry.max_price_pkr === 'number'
              ) {
                results[item.partTag] = {
                  minPricePkr: Math.round(entry.min_price_pkr),
                  maxPricePkr: Math.round(entry.max_price_pkr),
                  source: 'gemini_ai',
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
    }

    this.logger.error(`AI batch pricing service failed across all configured AI providers.`);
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
