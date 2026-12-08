"use client";

import jsQR from "jsqr";
import { useEffect, useRef, useState } from "react";

type QrScannerModalProps = {
  open: boolean;
  onClose: () => void;
  onScanned: (lockerCode: string) => void;
};

export function extractLockerCodeFromQr(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const param = url.searchParams.get("locker");
    if (param && param.trim()) return param.trim();
  } catch {
    // Not a full URL; check if it's a query string or plain code
    const match = trimmed.match(/locker=([^&\s]+)/i);
    if (match?.[1]) return decodeURIComponent(match[1]).trim();
  }
  return trimmed;
}

export function QrScannerModal({ open, onClose, onScanned }: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;

    const start = async () => {
      setError("");
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const tick = () => {
          if (cancelled) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState === v.HAVE_ENOUGH_DATA) {
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            const ctx = c.getContext("2d");
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const imgData = ctx.getImageData(0, 0, c.width, c.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height);
              if (code?.data) {
                const lockerCode = extractLockerCodeFromQr(code.data);
                if (lockerCode) {
                  onScanned(lockerCode);
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        setError("Không thể mở camera. Vui lòng cấp quyền camera cho trình duyệt.");
      }
    };

    void start();
    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [open, onScanned]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="boxora-enter w-full max-w-md rounded-t-[26px] border border-border bg-surface p-5 pb-7 shadow-[var(--shadow-sheet)] sm:rounded-[26px] sm:pb-5">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-surface-tertiary sm:hidden" />
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-lg font-semibold tracking-tight text-foreground">Quét mã QR trên tủ</h3>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 items-center rounded-xl bg-surface-secondary px-3 text-sm font-medium text-muted transition-colors hover:text-foreground"
          >
            Đóng
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          Đưa camera vào tem QR dán trên cụm tủ để xác nhận bạn đang đứng trước tủ.
        </p>
        {error ? (
          <div className="rounded-xl bg-danger/10 p-3.5 text-sm font-medium text-danger">{error}</div>
        ) : (
          <div className="relative overflow-hidden rounded-[20px] bg-black">
            <video ref={videoRef} className="h-64 w-full object-cover" playsInline muted />
            <div className="pointer-events-none absolute inset-6 rounded-2xl border-2 border-white/70" />
            <canvas ref={canvasRef} aria-hidden="true" className="hidden" />
          </div>
        )}
      </div>
    </div>
  );
}
