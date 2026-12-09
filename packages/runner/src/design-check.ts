import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LocalAttachment } from './attachments.js';

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

export const DESIGN_CRITERION = 'Follows the design images as closely as the ticket means them to be followed.';

/**
 * The images that may show how the change should look: the ticket's and the operator's from New job, then those sent
 * with messages. Which of them is a design is left to the check session, since a ticket also carries bug screenshots.
 */
export function designImages(jobDir: string, attachments: LocalAttachment[]): string[] {
  const messages = join(jobDir, 'attachments', 'messages');
  const sent = existsSync(messages) ? readdirSync(messages).filter(f => IMAGE.test(f)).sort().map(f => join(messages, f)) : [];
  return [...attachments.filter(a => a.kind === 'image').map(a => a.path), ...sent];
}

/** How the last criterion is judged, with the images to read. */
export function designGuide(images: string[]): string {
  return [
    `The last criterion compares the app with these images:`,
    ...images.map(p => `- ${p}`),
    '',
    'Read each image with the Read tool, then decide from the ticket and the image what it is for:',
    '- the final design: the ticket says to build it like this, or the image is a finished mockup of this screen. The app should have its parts, layout and look; small spacing or shade differences do not count;',
    '- a wireframe or sketch: only its parts and their arrangement count, not colours, fonts or sizes;',
    '- an example or reference (another screen, another product, "something like this"): only what the ticket says to take from it counts;',
    '- not a design (a bug screenshot, a log, the old screen): it does not count.',
    'Open the screen in the app and take a screenshot of it for this criterion. '
    + 'Mark it failed only for a difference that matters for what the image is for, and list each one as "the design shows X; the app shows Y", saying which kind of image it is. '
    + 'Sample numbers and placeholder text are not differences. Mark it passed when the screen follows the images that far, or when none is a design, and say which.',
  ].join('\n');
}
