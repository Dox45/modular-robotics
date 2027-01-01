import React, { useState } from 'react';
import {
  CircleDot,
  Download,
  Hand,
  Home,
  OctagonAlert,
  Play,
  Square,
  Target,
} from 'lucide-react';
import { radToDeg } from '../../shared/math';
import { useAppStore } from '../../shared/store';
import type { RecordedTrajectory } from '../../shared/types';
import { RoboticsScene } from '../../robotics/RoboticsScene';
import { exportTrajectoryToJsonl, trajectoryRecorder } from '../../simulation/HumanToRobotMapper';
import { multimodalEngine } from '../../interaction/MultimodalEngine';

export const RoboticsLabView: React.FC = () => {
  const [replayTraj, setReplayTraj] = useState<RecordedTrajectory | null>(null);

  const robot = useAppStore((s) => s.robot);
  const objects = useAppStore((s) => s.objects);
  const updateRobot = useAppStore((s) => s.updateRobot);
  const setRobotEmergencyStop = useAppStore((s) => s.setRobotEmergencyStop);
  const recordedTrajectories = useAppStore((s) => s.recordedTrajectories);
  const addRecordedTrajectory = useAppStore((s) => s.addRecordedTrajectory);
  const isRecording = useAppStore((s) => s.isRecordingTrajectory);
  const setIsRecording = useAppStore((s) => s.setIsRecordingTrajectory);
  const isReplaying = useAppStore((s) => s.isReplayingTrajectory);
  const pushFeedback = useAppStore((s) => s.pushFeedback);

  const toggleRecording = () => {
    if (isRecording) {
      const traj = trajectoryRecorder.stop();
      setIsRecording(false);
      if (traj) {
        addRecordedTrajectory(traj);
        pushFeedback(`Recorded demonstration (${traj.frameCount} frames)`, 'robotics', 'success');
        // Persist to backend if available
        void fetch('/api/trajectories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(traj),
        }).catch(() => {});
      }
    } else {
      trajectoryRecorder.start();
      setIsRecording(true);
      pushFeedback('Recording hand-to-robot demonstration...', 'robotics', 'info');
    }
  };

  const handleExportJsonl = (traj: RecordedTrajectory) => {
    const jsonl = exportTrajectoryToJsonl(traj);
    const blob = new Blob([jsonl], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${traj.id}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const triggerPickObject = (objId: string, objName: string) => {
    multimodalEngine.handleVoiceCommand({
      intent: 'grasp_object',
      arguments: { target: objId },
      targetReference: objId,
      confidence: 1,
      transcript: `Make the robot pick up ${objName}`,
      source: 'local-fallback',
      timestamp: Date.now(),
    });
  };

  return (
    <div className="relative w-full h-full overflow-hidden">
      <RoboticsScene
        replayTrajectory={replayTraj}
        onReplayComplete={() => setReplayTraj(null)}
      />

      {/* Left Robot Control & Safety Panel */}
      <div className="absolute top-4 left-4 z-20 glass-panel rounded-2xl p-3.5 w-64 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            RoboOS · 5-DOF Arm
          </span>
          <span
            className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
              robot.emergencyStopped
                ? 'bg-rose-500/25 text-rose-200'
                : 'bg-emerald-500/20 text-emerald-200'
            }`}
          >
            {robot.emergencyStopped ? 'E-STOP' : 'ONLINE'}
          </span>
        </div>

        {/* Emergency Stop */}
        <button
          data-gaze-id="robot-estop"
          onClick={() => setRobotEmergencyStop(!robot.emergencyStopped)}
          className={`w-full py-2.5 px-3 rounded-xl font-semibold text-xs flex items-center justify-center gap-2 transition ${
            robot.emergencyStopped
              ? 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 border border-amber-400/40'
              : 'bg-rose-600/85 hover:bg-rose-500 text-white shadow-lg shadow-rose-600/25'
          }`}
        >
          <OctagonAlert className="w-4 h-4" />
          {robot.emergencyStopped ? 'Release Emergency Stop' : 'EMERGENCY STOP'}
        </button>

        {/* Hand-to-Robot Teleoperation Toggle */}
        <button
          data-gaze-id="robot-hand-control"
          onClick={() => updateRobot({ handControlEnabled: !robot.handControlEnabled })}
          className={`w-full py-2 px-3 rounded-xl text-xs font-medium flex items-center justify-between transition ${
            robot.handControlEnabled
              ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
              : 'bg-slate-900/70 text-slate-400 hover:bg-slate-800'
          }`}
        >
          <span className="flex items-center gap-2">
            <Hand className="w-3.5 h-3.5" />
            Hand Teleoperation
          </span>
          <span className="font-mono text-[10px]">{robot.handControlEnabled ? 'ON' : 'OFF'}</span>
        </button>

        {/* Quick Pick-and-Place Targets */}
        <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
            Autonomous Pick & Place
          </div>
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {objects.slice(0, 5).map((obj) => (
              <button
                key={obj.id}
                data-gaze-id={`robot-pick-${obj.id}`}
                disabled={robot.emergencyStopped}
                onClick={() => triggerPickObject(obj.id, obj.name)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900/70 hover:bg-emerald-500/20 disabled:opacity-40 text-left text-xs text-slate-200 flex items-center justify-between transition"
              >
                <span className="flex items-center gap-2 truncate">
                  <Target className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate">Pick {obj.name}</span>
                </span>
              </button>
            ))}
          </div>
          <button
            data-gaze-id="robot-home"
            onClick={() =>
              multimodalEngine.handleVoiceCommand({
                intent: 'move_robot',
                arguments: { direction: 'home' },
                confidence: 1,
                transcript: 'Move robot home',
                source: 'local-fallback',
                timestamp: Date.now(),
              })
            }
            className="w-full py-1.5 rounded-lg bg-slate-900/50 hover:bg-slate-800 text-xs text-slate-300 flex items-center justify-center gap-1.5"
          >
            <Home className="w-3.5 h-3.5" />
            Return Home
          </button>
        </div>

        {/* Live Telemetry */}
        <div className="pt-2 border-t border-slate-800/80 space-y-1 font-mono text-[11px] text-slate-400">
          <div className="flex justify-between">
            <span>EE Pos</span>
            <span className="text-slate-200">
              {robot.endEffectorPosition.x.toFixed(2)}, {robot.endEffectorPosition.y.toFixed(2)},{' '}
              {robot.endEffectorPosition.z.toFixed(2)}
            </span>
          </div>
          <div className="flex justify-between">
            <span>J1/J2/J3</span>
            <span className="text-slate-200">
              {Math.round(radToDeg(robot.joints.baseYaw))}° /{' '}
              {Math.round(radToDeg(robot.joints.shoulderPitch))}° /{' '}
              {Math.round(radToDeg(robot.joints.elbowPitch))}°
            </span>
          </div>
          <div className="flex justify-between">
            <span>Gripper</span>
            <span className="text-cyan-300">
              {robot.heldObjectId ? 'GRASPING' : robot.joints.gripperOpen < 0.4 ? 'CLOSED' : 'OPEN'}
            </span>
          </div>
          {robot.activePlanDescription && (
            <div className="mt-1 px-2 py-1 rounded bg-cyan-500/15 text-cyan-200 text-[10px] truncate">
              {robot.activePlanDescription}
            </div>
          )}
        </div>
      </div>

      {/* Right Demonstration-to-Robot Recorder */}
      <div className="absolute top-4 right-4 z-20 glass-panel rounded-2xl p-3.5 w-64 space-y-3">
        <div className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
          Demonstration-to-Robot
        </div>
        <button
          data-gaze-id="robot-record-demo"
          onClick={toggleRecording}
          className={`w-full py-2 px-3 rounded-xl text-xs font-medium flex items-center justify-center gap-2 transition ${
            isRecording
              ? 'bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/50'
              : 'bg-slate-900/80 hover:bg-slate-800 text-slate-200'
          }`}
        >
          {isRecording ? (
            <>
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Recording Demo
            </>
          ) : (
            <>
              <CircleDot className="w-3.5 h-3.5 text-rose-400" />
              Record Hand Trajectory
            </>
          )}
        </button>

        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {recordedTrajectories.length === 0 ? (
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Record hand movements to replay them on the robot or export JSONL datasets for imitation learning.
            </p>
          ) : (
            recordedTrajectories.map((traj) => (
              <div
                key={traj.id}
                className="p-2 rounded-xl bg-slate-900/70 border border-slate-800/80 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs text-slate-200 truncate">{traj.name}</div>
                  <div className="text-[10px] font-mono text-slate-500">
                    {traj.frameCount} frames · {(traj.durationMs / 1000).toFixed(1)}s
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    disabled={isReplaying || robot.emergencyStopped}
                    onClick={() => setReplayTraj(traj)}
                    className="p-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 disabled:opacity-40"
                    title="Replay trajectory"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => handleExportJsonl(traj)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                    title="Export imitation-learning JSONL"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

