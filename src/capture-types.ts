import type { RequestMatchDetails, RuleSummary } from "./rules";

export interface CapturedHeader {
  name: string;
  value?: string;
  binaryValueBase64?: string;
}

export type CapturedFormValue = string | { base64: string };

export interface CapturedBody {
  text?: string;
  formData?: Record<string, CapturedFormValue[]>;
  raw?: Array<{ bytesBase64?: string; file?: string }>;
  error?: string;
}

export interface RequestHop {
  url: string;
  method: string;
  headers: CapturedHeader[];
  body?: CapturedBody;
  tabId: number;
  frameId: number;
  initiator?: string;
  resourceType: RequestMatchDetails["type"];
  timestamp: number;
  redirectUrl?: string;
  matchedRules: RuleSummary[];
  appliedRules: RuleSummary[];
  appliedRulesSource?: "page";
}

export interface CapturedRequest {
  requestId: string;
  url: string;
  finalUrl: string;
  method: string;
  headers: CapturedHeader[];
  body?: CapturedBody;
  tabId: number;
  frameId: number;
  initiator?: string;
  resourceType: RequestMatchDetails["type"];
  timestamp: number;
  hops: RequestHop[];
  matchedRules: RuleSummary[];
  appliedRules: RuleSummary[];
  appliedRulesSource?: "page";
  matchedRulesError?: string;
  error?: string;
}

export interface PageApplication {
  notificationId: string;
  url: string;
  method: string;
  initiator: string;
  timestamp: number;
  body?: CapturedBody;
  appliedRules: RuleSummary[];
}

export interface PageCapture {
  url: string;
  method: string;
  headers: CapturedHeader[];
  body?: CapturedBody;
  initiator: string;
  resourceType: RequestMatchDetails["type"];
  timestamp: number;
  appliedRules: RuleSummary[];
}

export interface PageSender {
  tabId: number;
  frameId: number;
}
