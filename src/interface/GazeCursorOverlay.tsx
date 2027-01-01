import React from 'react';
import { useAppStore } from '../shared/store';

export const GazeCursorOverlay: React.FC = () => {
  const gazeEvent = useAppStore((s) => s.gazeEvent);
  const gazeEnabled = useAppStore((s) => s.settings.gazeEnabled);
  const cameraStatus = useAppStore((s) => s.cameraStatus);
  const isCalibrating = useAppStore((s) => s.isCalibratingGaze);
  const interactionMode = useAppStore((s) => s.interactionMode);

  if (!gazeEnabled || cameraStatus !== 'active' || !gazeEvent || isCalibrating || interactionMode === 'gesture') {
    return null;
  }

  const { x, y } = gazeEvent.targetPosition;
  const radius = 18;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - gazeEvent.dwellProgress);
  const hasTarget = Boolean(gazeEvent.focusedElement || gazeEvent.focusedObjectId);

  return (
    <div className="fixed inset-0 pointer-events-none z-50" aria-hidden="true">
      <div
        className="absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-75"
        style={{ left: `${x}px`, top: `${y}px` }}
      >
        <svg width="48" height="48" viewBox="0 0 48 48" className="overflow-visible">
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke={hasTarget ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.22)'}
            strokeWidth="1.75"
          />
          {gazeEvent.dwellProgress > 0 && (
            <circle
              cx="24"
              cy="24"
              r={radius}
              fill="none"
              stroke="#ffffff"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 24 24)"
            />
          )}
          <circle
            cx="24"
            cy="24"
            r={gazeEvent.isBlinking ? 2 : 3.5}
            fill={gazeEvent.isBlinking ? '#a1a1aa' : '#ffffff'}
          />
        </svg>
      </div>
    </div>
  );
};
