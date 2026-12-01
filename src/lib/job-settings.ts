import { z } from 'zod';

/**
 * The one definition of resurrection job settings: defaults, validation and normalisation. Used by the form,
 * the API route and job creation, so a setting can never be dropped or defaulted differently on the way.
 */
export const PUBLISH_MODE_IDS = ['PATCH_ONLY', 'REVIEW_PR', 'AUTO_PR'] as const;

export interface JobSettings {
  publishMode: (typeof PUBLISH_MODE_IDS)[number];
  allowFork: boolean;
  allowPartial: boolean;
  deepAnalysis: boolean;
  autoRepair: boolean;
}

export const JOB_SETTING_DEFAULTS: Readonly<JobSettings> = Object.freeze({
  publishMode: 'PATCH_ONLY',
  allowFork: false,
  allowPartial: false,
  deepAnalysis: true,
  autoRepair: true,
});

export const CreateResurrectionSchema = z
  .object({
    url: z.string().trim().min(1, 'Enter a GitHub repository URL.').max(300),
    publishMode: z.enum(PUBLISH_MODE_IDS).default(JOB_SETTING_DEFAULTS.publishMode),
    allowFork: z.boolean().default(JOB_SETTING_DEFAULTS.allowFork),
    allowPartial: z.boolean().default(JOB_SETTING_DEFAULTS.allowPartial),
    deepAnalysis: z.boolean().default(JOB_SETTING_DEFAULTS.deepAnalysis),
    autoRepair: z.boolean().default(JOB_SETTING_DEFAULTS.autoRepair),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.publishMode !== 'PATCH_ONLY' && !v.autoRepair)
      ctx.addIssue({
        code: 'custom',
        path: ['autoRepair'],
        message:
          'A pull request needs automatic repair: with repair off nothing is changed, so there is nothing to publish.',
      });
  })
  // Fork and partial-publish permissions only mean something when a pull request is requested.
  .transform((v) => (v.publishMode === 'PATCH_ONLY' ? { ...v, allowFork: false, allowPartial: false } : v));

export type CreateResurrectionInput = z.infer<typeof CreateResurrectionSchema>;

/** Field-level messages for a 400 response. */
export function settingsErrors(error: z.ZodError): { field: string; message: string }[] {
  return error.issues.map((i) => ({
    field:
      i.path.join('.') ||
      (i.code === 'unrecognized_keys' ? ((i as { keys?: string[] }).keys?.join(', ') ?? '') : ''),
    message:
      i.code === 'unrecognized_keys'
        ? `Unsupported setting(s): ${(i as { keys?: string[] }).keys?.join(', ')}`
        : i.message,
  }));
}
