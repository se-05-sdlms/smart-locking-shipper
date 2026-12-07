"use client";

import { Button, Chip, Input, InputOTP, Label, REGEXP_ONLY_DIGITS, Spinner, TextField } from "@heroui/react";
import { LockOpen, Person, QrCode, Xmark } from "@gravity-ui/icons";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AuthUserSession,
  DeliveryApiError,
  getIncomingReturns,
  IncomingReturnItem,
  loginUser,
  recipientOpenCompartment,
  registerFreeUser,
  requestRegistrationOtp,
} from "./delivery-api";
import { QrScannerModal } from "./qr-scanner-modal";

const STORAGE_KEY = "boxora_shipper_auth";

type RecipientPortalProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
};

export function RecipientPortal({ open, onOpenChange, hideTrigger = false }: RecipientPortalProps = {}) {
  const [urlLockerCode, setUrlLockerCode] = useState<string | undefined>(undefined);
  const [session, setSession] = useState<AuthUserSession | null>(null);
  const [internalOpen, setInternalOpen] = useState(false);
  const sheetOpen = open ?? internalOpen;
  const setSheetOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [authMode, setAuthMode] = useState<"login" | "register" | "otp">("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [email, setEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [acceptedConsent, setAcceptedConsent] = useState(false);
  const [authError, setAuthError] = useState("");
  const [busy, setBusy] = useState(false);

  const [items, setItems] = useState<IncomingReturnItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [openingReturnId, setOpeningReturnId] = useState<string | null>(null);
  const [openedReturnId, setOpenedReturnId] = useState<string | null>(null);
  const [scanningReturnId, setScanningReturnId] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const params = new URLSearchParams(window.location.search);
        const code = params.get("locker")?.trim();
        if (code) setUrlLockerCode(code);
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) setSession(JSON.parse(raw) as AuthUserSession);
      } catch {
        // ignore
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const loadIncoming = useCallback(async (token: string) => {
    setLoadingItems(true);
    try {
      const data = await getIncomingReturns(token, urlLockerCode);
      setItems(data);
    } catch (err) {
      if (err instanceof DeliveryApiError && err.status === 401) {
        localStorage.removeItem(STORAGE_KEY);
        setSession(null);
        setItems([]);
        setAuthMode("login");
        setAuthError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      } else {
        setActionError(err instanceof DeliveryApiError ? err.message : "Không thể tải danh sách đơn.");
      }
    } finally {
      setLoadingItems(false);
    }
  }, [urlLockerCode]);

  useEffect(() => {
    if (!session?.accessToken || !sheetOpen) return;
    const id = window.setTimeout(() => {
      void loadIncoming(session.accessToken);
    }, 0);
    return () => window.clearTimeout(id);
  }, [sheetOpen, session, loadIncoming]);

  useEffect(() => {
    if (!openedReturnId || !session?.accessToken || !sheetOpen) return;
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      void loadIncoming(session.accessToken);
      if (ticks >= 10) {
        window.clearInterval(timer);
        setOpenedReturnId(null);
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [openedReturnId, session, sheetOpen, loadIncoming]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setAuthError("");
    try {
      const res = await loginUser(identifier.trim(), password);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(res));
      setSession(res);
      setAuthMode("login");
    } catch (err) {
      setAuthError(err instanceof DeliveryApiError ? err.message : "Đăng nhập thất bại.");
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setAuthError("");
    try {
      await requestRegistrationOtp(phoneNumber.trim(), email.trim());
      setAuthMode("otp");
    } catch (err) {
      setAuthError(err instanceof DeliveryApiError ? err.message : "Không thể gửi OTP.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setAuthError("");
    try {
      const res = await registerFreeUser({
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim(),
        email: email.trim(),
        password,
        otpCode: otpCode.trim(),
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(res));
      setSession(res);
    } catch (err) {
      setAuthError(err instanceof DeliveryApiError ? err.message : "Mã OTP không đúng.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_KEY);
    setSession(null);
    setItems([]);
    setAuthError("");
    setActionError("");
    setActionMessage("");
    setAuthMode("login");
  };

  const executeOpen = async (returnId: string, lockerCode: string) => {
    if (!session || openingReturnId) return;
    setOpeningReturnId(returnId);
    setActionError("");
    setActionMessage("");
    try {
      const res = await recipientOpenCompartment(session.accessToken, returnId, lockerCode);
      setOpenedReturnId(returnId);
      setActionMessage(`Đã mở ngăn ${res.compartmentCode} tại tủ ${lockerCode}. Vui lòng lấy đồ và đóng cửa.`);
      await loadIncoming(session.accessToken);
    } catch (err) {
      setActionError(err instanceof DeliveryApiError ? err.message : "Không thể mở ngăn.");
      await loadIncoming(session.accessToken);
    } finally {
      setOpeningReturnId(null);
    }
  };

  const pendingCount = items.filter((i) => i.status === "Deposited" || i.status === 2).length;

  return (
    <>
      {!hideTrigger ? (
        <button
          type="button"
          onClick={() => {
            setAuthError("");
            setActionError("");
            setActionMessage("");
            setSheetOpen(true);
          }}
          className="inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface px-3 text-xs font-semibold text-foreground shadow-xs transition-transform active:scale-95"
        >
          <span className="flex size-5 items-center justify-center rounded-full bg-accent-soft text-accent">
            <Person className="size-3.5" />
          </span>
          {session ? (
            <span className="max-w-[140px] truncate tabular-nums">
              {session.phoneNumber || session.fullName || "Đã đăng nhập"}
              {pendingCount > 0 ? ` (${pendingCount})` : ""}
            </span>
          ) : (
            <span>Tài khoản</span>
          )}
        </button>
      ) : null}

      {sheetOpen && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs sm:items-center sm:p-4">
              <div className="boxora-enter max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-[26px] border border-border bg-surface p-5 pb-8 shadow-[var(--shadow-sheet)] sm:rounded-[26px] sm:pb-6">
                <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-surface-tertiary sm:hidden" />
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-semibold tracking-tight text-foreground">
                      {session
                        ? "Đồ gửi tới bạn"
                        : authMode === "login"
                          ? "Đăng nhập Boxora"
                          : authMode === "register"
                            ? "Đăng ký tài khoản"
                            : "Xác thực Email"}
                    </h3>
                    {session ? (
                      <p className="text-xs text-muted">
                        {[session.fullName || session.phoneNumber, urlLockerCode ? `Tủ ${urlLockerCode}` : null]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    {session ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          isDisabled={loadingItems}
                          onPress={() => {
                            setActionError("");
                            setActionMessage("");
                            void loadIncoming(session.accessToken);
                          }}
                        >
                          {loadingItems ? "Đang tải…" : "Làm mới"}
                        </Button>
                        <Button size="sm" variant="ghost" onPress={handleLogout}>
                          Đăng xuất
                        </Button>
                      </>
                    ) : null}
                    <Button isIconOnly size="sm" variant="ghost" aria-label="Đóng" onPress={() => setSheetOpen(false)}>
                      <Xmark className="size-5" />
                    </Button>
                  </div>
                </div>

            {session ? (
              <div className="flex flex-col gap-3">
                {actionMessage ? (
                  <div className="rounded-xl bg-success/10 p-3 text-xs font-medium text-success">
                    {actionMessage}
                  </div>
                ) : null}
                {actionError ? (
                  <div className="rounded-xl bg-danger/10 p-3 text-xs font-medium text-danger">
                    {actionError}
                  </div>
                ) : null}

                {loadingItems ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-muted">
                    <Spinner size="sm" />
                    <span>Đang tải danh sách đơn...</span>
                  </div>
                ) : items.length === 0 ? (
                  <p className="rounded-2xl bg-surface-secondary px-4 py-4 text-center text-xs text-muted">
                    Hiện chưa có đơn nào gửi tới SĐT của bạn{urlLockerCode ? ` tại tủ ${urlLockerCode}` : ""}.
                  </p>
                ) : (
                  items.map((item) => {
                    const isDeposited = item.status === "Deposited" || item.status === 2;
                    return (
                      <div key={item.id} className="rounded-[20px] border border-border bg-surface-secondary/50 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-foreground">Từ: {item.senderName}</p>
                            <p className="mt-0.5 text-xs text-muted tabular-nums">
                              Tủ {item.lockerCode} · Ngăn {item.compartmentCode ?? "-"}
                            </p>
                            {item.note ? <p className="mt-1 text-xs text-muted">{item.note}</p> : null}
                          </div>
                          <Chip size="sm" color={isDeposited ? "accent" : "default"} variant="soft">
                            {isDeposited ? "Chờ lấy" : "Đã lấy"}
                          </Chip>
                        </div>
                        {isDeposited ? (
                          openedReturnId === item.id ? (
                            <div className="mt-3 rounded-xl bg-success/10 px-3 py-2 text-center text-xs font-medium text-success">
                              Ngăn {item.compartmentCode ?? "-"} đã mở — vui lòng lấy đồ và đóng cửa…
                            </div>
                          ) : (
                            <Button
                              className="mt-3 h-10 w-full rounded-xl bg-accent font-semibold text-accent-foreground"
                              size="sm"
                              isDisabled={openingReturnId !== null}
                              onPress={() => {
                                if (urlLockerCode) {
                                  void executeOpen(item.id, urlLockerCode);
                                } else {
                                  setScanningReturnId(item.id);
                                }
                              }}
                            >
                              {openingReturnId === item.id ? (
                                "Đang mở ngăn…"
                              ) : urlLockerCode ? (
                                <>
                                  <LockOpen className="size-4" />
                                  Mở ngăn nhận đồ
                                </>
                              ) : (
                                <>
                                  <QrCode className="size-4" />
                                  Quét QR tủ để mở ngăn
                                </>
                              )}
                            </Button>
                          )
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : authMode === "login" ? (
              <form onSubmit={handleLogin} className="flex flex-col gap-3">
                <TextField isRequired>
                  <Label>SĐT hoặc Email</Label>
                  <Input
                    placeholder="0900000002"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                  />
                </TextField>
                <TextField isRequired>
                  <Label>Mật khẩu</Label>
                  <Input
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </TextField>
                {authError ? <p className="text-xs text-danger">{authError}</p> : null}
                <Button type="submit" className="mt-1 h-11 w-full rounded-xl bg-accent font-semibold text-accent-foreground" isDisabled={busy}>
                  {busy ? "Đang đăng nhập..." : "Đăng nhập"}
                </Button>
                <Button
                  className="w-full"
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    setAuthError("");
                    setAuthMode("register");
                  }}
                >
                  Chưa có tài khoản? Đăng ký miễn phí
                </Button>
              </form>
            ) : authMode === "register" ? (
              <form onSubmit={handleRegister} className="flex flex-col gap-3">
                <TextField isRequired>
                  <Label>Họ và tên</Label>
                  <Input placeholder="Nguyễn Văn A" value={fullName} onChange={(e) => setFullName(e.target.value)} />
                </TextField>
                <TextField isRequired>
                  <Label>Số điện thoại</Label>
                  <Input type="tel" placeholder="0905..." value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} />
                </TextField>
                <TextField isRequired>
                  <Label>Email (nhận mã OTP)</Label>
                  <Input type="email" placeholder="name@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                </TextField>
                <TextField isRequired>
                  <Label>Mật khẩu</Label>
                  <Input type="password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} />
                </TextField>
                <label className="flex cursor-pointer items-start gap-2.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={acceptedConsent}
                    onChange={(e) => setAcceptedConsent(e.target.checked)}
                    className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                  />
                  <span>Tôi đồng ý với Điều khoản sử dụng và Chính sách bảo mật (v1.0)</span>
                </label>
                {authError ? <p className="text-xs text-danger">{authError}</p> : null}
                <Button type="submit" className="mt-1 h-11 w-full rounded-xl bg-accent font-semibold text-accent-foreground" isDisabled={busy || !acceptedConsent}>
                  {busy ? "Đang gửi OTP..." : "Tiếp tục & Gửi OTP Email"}
                </Button>
                <Button
                  className="w-full"
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    setAuthError("");
                    setAuthMode("login");
                  }}
                >
                  Đã có tài khoản? Đăng nhập
                </Button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="flex flex-col items-center gap-4">
                <p className="text-center text-xs text-muted">
                  Nhập mã OTP 6 số đã gửi về <strong>{email}</strong>
                </p>
                <InputOTP
                  maxLength={6}
                  pattern={REGEXP_ONLY_DIGITS}
                  value={otpCode}
                  onChange={setOtpCode}
                >
                  <InputOTP.Group>
                    <InputOTP.Slot index={0} />
                    <InputOTP.Slot index={1} />
                    <InputOTP.Slot index={2} />
                    <InputOTP.Slot index={3} />
                    <InputOTP.Slot index={4} />
                    <InputOTP.Slot index={5} />
                  </InputOTP.Group>
                </InputOTP>
                {authError ? <p className="text-xs text-danger">{authError}</p> : null}
                <Button type="submit" className="h-11 w-full rounded-xl bg-accent font-semibold text-accent-foreground" isDisabled={busy || otpCode.length < 6}>
                  {busy ? "Đang xác thực..." : "Xác thực & Hoàn tất"}
                </Button>
              </form>
            )}
              </div>
            </div>,
            document.body,
          )
        : null}

      <QrScannerModal
        open={scanningReturnId !== null}
        onClose={() => setScanningReturnId(null)}
        onScanned={(scannedCode) => {
          const id = scanningReturnId;
          setScanningReturnId(null);
          if (id) void executeOpen(id, scannedCode);
        }}
      />
    </>
  );
}
