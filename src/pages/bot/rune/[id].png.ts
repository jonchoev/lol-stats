// Rune icons shrunk to 128px for the Discord bot: a few Data Dragon rune icons are bigger than
// Discord's 256 KB emoji limit.
import { getRuneTrees, runeIcon } from '../../../lib/ddragon';

export async function getStaticPaths() {
  const out = [];
  for (const t of await getRuneTrees()) {
    out.push({ params: { id: String(t.id) }, props: { url: runeIcon(t.icon) } });
    for (const s of t.slots) for (const r of s.runes) out.push({ params: { id: String(r.id) }, props: { url: runeIcon(r.icon) } });
  }
  return out;
}

export async function GET({ props }: { props: { url: string } }) {
  const src = Buffer.from(await (await fetch(props.url)).arrayBuffer());
  let png: Buffer = src;
  try {
    const sharp = (await import('sharp')).default;
    png = await sharp(src).resize(128, 128, { fit: 'inside' }).png().toBuffer();
  } catch {
    // sharp missing: keep the original (fine unless it is over 256 KB)
  }
  return new Response(png, { headers: { 'content-type': 'image/png' } });
}
