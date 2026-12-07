export type DeliverySession = {
  id: string;
  guestSessionToken: string;
  status: number;
  sessionExpiresAt: string;
};

export type DeliverySummary = {
  id: string;
  status: number;
  parcelImageUrl: string | null;
  sessionExpiresAt: string;
};

export type GuestDeliveryStatus = {
  requestId: string;
  status: "Started" | "PendingApproval" | "Approved" | "Allocated" | "Deposited" | "Rejected" | "Expired" | "Cancelled" | "Failed";
  approvalExpiresAt: string | null;
  compartmentCode: string | null;
  reservationExpiresAt: string | null;
  parcelId: string | null;
  failureCode: string | null;
  failureDetail: string | null;
};

export type CompartmentReservation = {
  requestId: string;
  reservationId: string;
  compartmentId: string;
  compartmentCode: string;
  reservedAt: string;
  reservationExpiresAt: string;
};

export type ReturnPickupSession = {
  completed?: boolean;
  returnRequestId: string;
  guestSessionToken: string;
  lockerCode: string;
  compartmentCode: string;
  imageUrl: string;
  expiresAt: string;
};

export class DeliveryApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const apiBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/+$/, "") || "/backend";

export function getApiUrl(path: string) {
  return `${apiBaseUrl}${path}`;
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(getApiUrl(path), init);
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    throw new DeliveryApiError(
      payload?.message ?? payload?.detail ?? payload?.title ?? "Không thể kết nối với hệ thống. Vui lòng thử lại.",
      response.status,
      typeof payload?.code === "string" ? payload.code : undefined,
    );
  }

  return payload as T;
}

export const initiateDelivery = (lockerCode: string) =>
  request<DeliverySession>("/delivery-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lockerCode }),
  });

export async function uploadParcelFile(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);

  const result = await request<{ url: string }>("/images", {
    method: "POST",
    body: formData,
  });

  return result.url;
}

export type WaybillOcrResult = {
  status: "Succeeded" | "Failed";
  phones: string[];
  isMasked: boolean;
  parcelImageUrl: string;
};

// Uploads the parcel photo and reads the recipient phone number from the waybill on it.
// A "Failed" status is not an error: the Shipper simply types the number.
export async function scanWaybill(requestId: string, guestSessionToken: string, file: File) {
  const formData = new FormData();
  formData.append("file", file);

  return request<WaybillOcrResult>(`/delivery-requests/${requestId}:waybill-ocr`, {
    method: "POST",
    headers: { "X-Guest-Session-Token": guestSessionToken },
    body: formData,
  });
}

export const resolveRecipient = (requestId: string, guestSessionToken: string, phone: string) =>
  request<{ fullName: string }>(`/delivery-requests/${requestId}:resolve-recipient`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Token": guestSessionToken,
    },
    body: JSON.stringify({ phone }),
  });

// parcelImageUrl is omitted when the photo was already stored by scanWaybill.
export const submitDelivery = (
  requestId: string,
  guestSessionToken: string,
  parcelImageUrl: string | null,
  recipientPhone: string,
) =>
  request<DeliverySummary>(`/delivery-requests/${requestId}:submit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Guest-Session-Token": guestSessionToken,
    },
    body: JSON.stringify({ ...(parcelImageUrl ? { parcelImageUrl } : {}), recipientPhone }),
  });

export const getDeliveryStatus = (requestId: string, guestSessionToken: string) =>
  request<GuestDeliveryStatus>(`/delivery-requests/${requestId}`, {
    method: "GET",
    headers: { "X-Guest-Session-Token": guestSessionToken },
  });

export const cancelDelivery = (requestId: string, guestSessionToken: string) =>
  request<DeliverySummary>(`/delivery-requests/${requestId}:cancel`, {
    method: "POST",
    headers: { "X-Guest-Session-Token": guestSessionToken },
  });

export const reserveCompartment = (requestId: string, guestSessionToken: string) =>
  request<CompartmentReservation>(`/delivery-requests/${requestId}:openCompartment`, {
    method: "POST",
    headers: { "X-Guest-Session-Token": guestSessionToken },
  });

export const validateReturnPickup = (lockerCode: string, pickupCode: string) =>
  request<ReturnPickupSession>("/return-pickup-sessions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lockerCode, pickupCode }),
  });

export const openReturnPickup = (session: ReturnPickupSession) =>
  request<ReturnPickupSession>(`/return-pickup-sessions/${session.returnRequestId}:openCompartment`, {
    method: "POST", headers: { "X-Guest-Session-Token": session.guestSessionToken },
  });

// Matches the incident types accepted by the backend for guest reports.
export type GuestIncidentType = "Compartment" | "Locker" | "Parcel" | "Return" | "Other";

export type GuestIncident = {
  id: string;
  referenceCode: string;
  status: number;
  createdAt: string;
  lookupToken?: string | null;
};

export type GuestIncidentRequest = {
  lockerCode: string;
  type: GuestIncidentType;
  title: string;
  description: string;
  deliveryRequestId?: string;
  returnRequestId?: string;
  contactPhone?: string;
  contactName?: string;
};

export type GuestLockerDispatchSummary = {
  id: string;
  status: number;
  operatorUserId: string | null;
  operatorName: string | null;
  estimatedMinutes: number | null;
  estimatedArrivalAt: string | null;
  departedAt: string | null;
  arrivedAt: string | null;
  affectedIncidentCount: number;
};

export type GuestIncidentStatusDetail = {
  id: string;
  referenceCode: string;
  type: string;
  category: string | null;
  status: number;
  workflowStage: number;
  title: string;
  lockerCode: string;
  lockerAddress: string;
  compartmentCode: string | null;
  resolutionSummary: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  activeDispatch: GuestLockerDispatchSummary | null;
  timeline: Array<{ actionType: string; notes: string | null; createdAt: string }>;
};

export const reportGuestIncident = (body: GuestIncidentRequest, guestSessionToken?: string) =>
  request<GuestIncident>("/incidents/guest", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(guestSessionToken ? { "X-Guest-Session-Token": guestSessionToken } : {}) },
    body: JSON.stringify(body),
  });

export const getGuestIncidentStatus = (
  referenceCode: string,
  lookupToken?: string,
  guestSessionToken?: string,
) => {
  const ref = encodeURIComponent(referenceCode.trim().toUpperCase());
  const headers = {
    ...(lookupToken?.trim() ? { "X-Incident-Lookup-Token": lookupToken.trim() } : {}),
    ...(guestSessionToken?.trim() ? { "X-Guest-Session-Token": guestSessionToken.trim() } : {}),
  };
  return request<GuestIncidentStatusDetail>(`/incidents/guest/${ref}`, {
    method: "GET",
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  });
};

export const getReturnPickup = (session: ReturnPickupSession) =>
  request<ReturnPickupSession>(`/return-pickup-sessions/${session.returnRequestId}`, {
    method: "GET", headers: { "X-Guest-Session-Token": session.guestSessionToken },
  });

export type AuthUserSession = {
  accessToken: string;
  userId: string;
  fullName: string;
  phoneNumber: string;
  email: string;
  role: string;
};

export type IncomingReturnItem = {
  id: string;
  status: number | string;
  senderName: string;
  lockerId: string;
  lockerCode: string;
  lockerName: string;
  lockerAddress: string;
  compartmentCode: string | null;
  imageUrl: string;
  note: string | null;
  pickupCode: string;
  depositedAt: string | null;
  pickedUpAt: string | null;
};

type BackendAuthTokenResponse = {
  accessToken: string;
  user?: {
    id?: string;
    phoneNumber?: string | null;
    email?: string | null;
    role?: string;
  };
};

function mapAuthSession(res: BackendAuthTokenResponse, fallbackFullName = ""): AuthUserSession {
  return {
    accessToken: res.accessToken,
    userId: res.user?.id ?? "",
    fullName: fallbackFullName,
    phoneNumber: res.user?.phoneNumber ?? "",
    email: res.user?.email ?? "",
    role: res.user?.role ?? "Resident",
  };
}

export const loginUser = async (loginIdentifier: string, password: string): Promise<AuthUserSession> => {
  const res = await request<BackendAuthTokenResponse>("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ loginIdentifier, password }),
  });
  return mapAuthSession(res);
};

export const requestRegistrationOtp = (phoneNumber: string, email: string) =>
  request<void>("/auth/registration-otp/request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phoneNumber, email }),
  });

export const registerFreeUser = async (payload: {
  fullName: string;
  phoneNumber: string;
  email: string;
  password: string;
  otpCode: string;
}): Promise<AuthUserSession> => {
  const res = await request<BackendAuthTokenResponse>("/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...payload,
      registeredLockerId: null,
      termsVersion: "1.0",
      privacyVersion: "1.0",
      consentedAt: new Date().toISOString(),
    }),
  });
  return mapAuthSession(res, payload.fullName);
};

export const getIncomingReturns = (accessToken: string, lockerCode?: string) => {
  const qs = lockerCode ? `?lockerCode=${encodeURIComponent(lockerCode)}` : "";
  return request<IncomingReturnItem[]>(`/returns/incoming${qs}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
};

export const recipientOpenCompartment = (accessToken: string, id: string, scannedLockerCode: string) =>
  request<{ returnRequestId: string; compartmentCode: string; accessEventId: string }>(`/returns/${id}:recipientOpenCompartment`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ scannedLockerCode }),
  });
