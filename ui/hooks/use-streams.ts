import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useStudio } from "../studio/context";

const STREAMS_PAGE_SIZE = 1000;

interface StreamsApiItem {
  created_at: string;
  epoch: number;
  expires_at: string | null;
  name: string;
  next_offset: string;
  observability?: StreamObservabilityApiPayload | null;
  profile?: string | null;
  sealed_through: string;
  uploaded_through: string;
}

interface StreamObservabilityApiPayload {
  request?: {
    events_stream?: unknown;
    traces_stream?: unknown;
  } | null;
}

export interface StudioStreamRequestObservability {
  eventsStream: string;
  tracesStream: string;
}

export interface StudioStreamObservability {
  request: StudioStreamRequestObservability | null;
}

export interface StudioStream {
  createdAt: string;
  epoch: number;
  expiresAt: string | null;
  name: string;
  nextOffset: string;
  observability: StudioStreamObservability | null;
  profile: string | null;
  sealedThrough: string;
  uploadedThrough: string;
}

export interface UseStreamsArgs {
  refreshIntervalMs?: number;
}

function isStreamsApiItem(value: unknown): value is StreamsApiItem {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const item = value as Partial<StreamsApiItem>;

  return (
    typeof item.created_at === "string" &&
    typeof item.epoch === "number" &&
    (item.expires_at === null || typeof item.expires_at === "string") &&
    typeof item.name === "string" &&
    typeof item.next_offset === "string" &&
    (item.observability == null ||
      (typeof item.observability === "object" &&
        !Array.isArray(item.observability))) &&
    (item.profile == null || typeof item.profile === "string") &&
    typeof item.sealed_through === "string" &&
    typeof item.uploaded_through === "string"
  );
}

function parseNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function normalizeStreamObservability(
  value: unknown,
): StudioStreamObservability | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const observability = value as StreamObservabilityApiPayload;
  const request = observability.request;

  if (typeof request !== "object" || request === null) {
    return null;
  }

  const eventsStream = parseNullableString(request.events_stream);
  const tracesStream = parseNullableString(request.traces_stream);

  if (!eventsStream || !tracesStream) {
    return null;
  }

  return {
    request: {
      eventsStream,
      tracesStream,
    },
  };
}

function createStreamsListUrl(streamsUrl: string | undefined): string {
  const trimmed = streamsUrl?.trim();

  if (!trimmed) {
    return "";
  }

  const suffix = `/v1/streams?limit=${STREAMS_PAGE_SIZE}&offset=0`;

  try {
    const url = new URL(trimmed);
    const pathname = url.pathname.replace(/\/+$/, "");

    url.pathname = pathname.endsWith("/v1/streams")
      ? pathname
      : `${pathname}/v1/streams`;
    url.search = `?limit=${STREAMS_PAGE_SIZE}&offset=0`;
    url.hash = "";

    return url.toString();
  } catch {
    const pathname = trimmed.replace(/[?#].*$/, "").replace(/\/+$/, "");

    return pathname.endsWith("/v1/streams")
      ? `${pathname}?limit=${STREAMS_PAGE_SIZE}&offset=0`
      : `${pathname}${suffix}`;
  }
}

function sortStreams(streams: StudioStream[]): StudioStream[] {
  return [...streams].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

export function useStreams(args?: UseStreamsArgs) {
  const { isViewAllowed, streamsUrl } = useStudio();
  const isStreamAllowed = isViewAllowed ? isViewAllowed("stream") : true;
  const refreshIntervalMs = args?.refreshIntervalMs;
  const streamsListUrl = useMemo(
    () => createStreamsListUrl(streamsUrl),
    [streamsUrl],
  );
  const hasStreamsServer = streamsListUrl.length > 0;

  const query = useQuery<StudioStream[]>({
    enabled: hasStreamsServer && isStreamAllowed,
    queryFn: async ({ signal }) => {
      const response = await fetch(streamsListUrl, {
        signal,
      });

      if (!response.ok) {
        throw new Error(
          `Failed loading streams (${response.status} ${response.statusText})`,
        );
      }

      const payload = (await response.json()) as unknown;

      if (!Array.isArray(payload) || !payload.every(isStreamsApiItem)) {
        throw new Error("Streams server returned an invalid response shape.");
      }

      return sortStreams(
        payload.map((stream) => ({
          createdAt: stream.created_at,
          epoch: stream.epoch,
          expiresAt: stream.expires_at,
          name: stream.name,
          nextOffset: stream.next_offset,
          observability: normalizeStreamObservability(stream.observability),
          profile: stream.profile ?? null,
          sealedThrough: stream.sealed_through,
          uploadedThrough: stream.uploaded_through,
        })),
      );
    },
    queryKey: ["streams", streamsListUrl],
    refetchInterval:
      typeof refreshIntervalMs === "number" && refreshIntervalMs > 0
        ? refreshIntervalMs
        : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    retryOnMount: false,
    staleTime: Infinity,
  });

  return {
    ...query,
    hasStreamsServer,
    streams: query.data ?? [],
  };
}
