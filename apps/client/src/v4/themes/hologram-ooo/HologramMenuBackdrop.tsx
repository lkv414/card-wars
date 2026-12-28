import type { Quality } from '../../stores/settingsStore';

export interface HologramMenuBackdropProps {
  quality: Quality;
}

/**
 * Lightweight holographic perspective floor grid inspired by the Adventure Time Card Wars table.
 * Automatically renders a crisp static variant when quality is low or prefers-reduced-motion is active.
 */
export default function HologramMenuBackdrop({ quality }: HologramMenuBackdropProps) {
  const isLow = quality === 'low';

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none overflow-hidden"
      style={{ zIndex: 0 }}
    >
      {/* Subtle horizon gradient wash */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, var(--cw-surface) 0%, #0A1B20 48%, #0E2A30 100%)',
        }}
      />

      {/* Perspective holographic grid plane */}
      <div
        className="absolute inset-x-[-20%] bottom-[-12%] h-[58%]"
        style={{
          perspective: '420px',
          perspectiveOrigin: '50% 0%',
        }}
      >
        <div
          className={isLow ? 'h-full w-full' : 'h-full w-full opacity-90'}
          style={{
            transform: 'rotateX(68deg)',
            transformOrigin: '50% 0%',
            backgroundImage:
              'linear-gradient(to right, rgba(92, 234, 217, 0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(92, 234, 217, 0.16) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            maskImage: 'linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.85) 35%, rgba(0,0,0,1) 100%)',
            WebkitMaskImage:
              'linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.85) 35%, rgba(0,0,0,1) 100%)',
          }}
        />
      </div>

      {/* Crisp horizon rule */}
      <div
        className="absolute inset-x-0 top-[48%] h-px"
        style={{
          background:
            'linear-gradient(90deg, transparent 0%, rgba(92, 234, 217, 0.35) 28%, rgba(92, 234, 217, 0.52) 50%, rgba(92, 234, 217, 0.35) 72%, transparent 100%)',
        }}
      />

      {/* Subtle scanline texture (disabled on low quality) */}
      {!isLow && (
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'repeating-linear-gradient(0deg, rgba(167, 243, 232, 0.08) 0px, rgba(167, 243, 232, 0.08) 1px, transparent 1px, transparent 4px)',
          }}
        />
      )}
    </div>
  );
}
