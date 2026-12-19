import { ImageResponse } from 'next/og';

export const alt = 'Agentic Business OS — Bank statement in. Sorted books out.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#eff6ff', padding: '70px', fontFamily: 'sans-serif', borderTop: '14px solid #2563eb' }}>
        <div style={{ display: 'flex', color: '#2563eb', fontSize: 38, fontWeight: 700 }}>Agentic Business OS</div>
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 60, color: '#0f172a', fontSize: 76, fontWeight: 800, lineHeight: 1.1 }}>
          <span>Bank statement in.</span>
          <span>Sorted books out.</span>
        </div>
        <div style={{ display: 'flex', marginTop: 40, color: '#475569', fontSize: 34 }}>
          AI sorts the rows. You approve only what needs your OK.
        </div>
        <div style={{ display: 'flex', marginTop: 50 }}>
          <span style={{ background: '#dbeafe', color: '#1e40af', fontSize: 30, fontWeight: 700, padding: '14px 28px', borderRadius: 16 }}>Free early access</span>
        </div>
      </div>
    ),
    { ...size },
  );
}
