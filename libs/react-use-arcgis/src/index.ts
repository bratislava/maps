import { useEffect, useState } from "react";

import { Feature, FeatureCollection } from "geojson";

const parseArcgisJson = async <T>(
  res: Response,
  requestUrl: string
): Promise<T> => {
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} (${requestUrl})`);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new Error(
      `Invalid JSON response (${requestUrl}): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (
    json &&
    typeof json === "object" &&
    "error" in json &&
    (json as { error?: unknown }).error
  ) {
    const arcgisError = (json as { error: { code?: number; message?: string } })
      .error;
    const code = arcgisError.code !== undefined ? ` ${arcgisError.code}` : "";
    const message = arcgisError.message ?? "Unknown ArcGIS error";
    throw new Error(`ArcGIS error${code}: ${message} (${requestUrl})`);
  }

  return json as T;
};

const filterValidFeatures = (rawFeatures: Feature[], startId = 0) => {
  let featureId = startId;

  // gis server can return erroneous data and still return 200 status - skip them so that at least correct data get displayed
  const features = rawFeatures
    // we are looking for features with coordinates
    // every other geometry type then GeometryCollection have coordinates
    .filter(
      (feature) =>
        // this explicit check is intended,
        // on one hand we have types that says that geometry is mandatory.
        // on the other hand fetchFromArcgis is sending data where geometry is missing
        // and it was causing error, hence the explicit check
        feature &&
        feature.geometry &&
        feature.geometry.type !== "GeometryCollection" &&
        feature.geometry.coordinates
    )
    .map((feature) => {
      featureId++;
      return {
        ...feature,
        id: featureId,
      };
    });

  return {
    features,
    filteredCount: rawFeatures.length - features.length,
  };
};

export const fetchFromArcgis = async (
  url: string,
  {
    offset,
    count,
    format,
    signal,
  }: {
    offset?: number;
    count?: number;
    format?: string;
    signal?: AbortSignal;
  }
): Promise<FeatureCollection> => {
  const requestUrl = [
    `${url}/query?where=1=1`,
    "&outFields=*",
    "&returnGeometry=true",
    "&featureEncoding=esriDefault",
    offset ? `&resultOffset=${offset}` : "",
    count ? `&resultRecordCount=${count}` : "",
    format ? `&f=${format}` : "&f=pgeojson",
  ].join("");

  const res = await fetch(requestUrl, { signal });
  const json = await parseArcgisJson<FeatureCollection>(res, requestUrl);

  if (!Array.isArray(json?.features)) {
    throw new Error(
      `Missing features array in ArcGIS response (${requestUrl})`
    );
  }

  return json;
};

export const fetchCount = async (url: string, signal?: AbortSignal) => {
  const requestUrl = [
    `${url}/query?where=1=1`,
    "featureEncoding=esriDefault",
    "returnCountOnly=true",
    "f=pjson",
  ].join("&");

  const res = await fetch(requestUrl, { signal });
  const json = await parseArcgisJson<{ count?: number }>(res, requestUrl);
  return typeof json.count === "number" ? json.count : 0;
};

const DEFAULT_OPTIONS = {
  countPerRequest: 1000,
  pagination: true,
  format: "pgeojson",
};

export interface ArcgisResult {
  data: FeatureCollection;
  warning?: {
    filteredCount: number;
    totalCount: number;
    message: string;
  };
}

export const fetchAllFromArcgis = async (
  url: string,
  options?: IUseArcgisOptions
): Promise<ArcgisResult> => {
  const countPerRequest =
    options?.countPerRequest ?? DEFAULT_OPTIONS.countPerRequest;
  const pagination = options?.pagination ?? DEFAULT_OPTIONS.pagination;
  const format = options?.format ?? DEFAULT_OPTIONS.format;
  const signal = options?.signal;

  let features: Feature[] = [];
  let totalFeaturesReceived = 0;
  let filteredCount = 0;
  let failedChunkCount = 0;
  let totalChunkCount = 0;

  if (pagination) {
    const totalCount = await fetchCount(url, signal);
    const requestCount = Math.ceil(totalCount / countPerRequest);
    totalChunkCount = requestCount;

    if (requestCount > 0) {
      const chunkResults = await Promise.allSettled(
        Array(requestCount)
          .fill(null)
          .map(async (_chunk, index) => {
            const offset = countPerRequest * index;
            const data = await fetchFromArcgis(url, {
              offset,
              count: countPerRequest,
              format,
              signal,
            });
            return data.features;
          })
      );

      const fulfilledChunks: Feature[][] = [];
      const rejectedReasons: unknown[] = [];

      for (const chunkResult of chunkResults) {
        if (chunkResult.status === "fulfilled") {
          fulfilledChunks.push(chunkResult.value);
        } else {
          rejectedReasons.push(chunkResult.reason);
        }
      }

      failedChunkCount = rejectedReasons.length;

      if (failedChunkCount === requestCount) {
        throw rejectedReasons[0];
      }

      const allFeatures = fulfilledChunks.flat();
      totalFeaturesReceived = allFeatures.length;
      const filtered = filterValidFeatures(allFeatures);
      features = filtered.features;
      filteredCount = filtered.filteredCount;
    }
  } else {
    const data = await fetchFromArcgis(url, { format, signal });
    totalFeaturesReceived = data.features.length;
    const filtered = filterValidFeatures(data.features);
    features = filtered.features;
    filteredCount = filtered.filteredCount;
  }

  const result: ArcgisResult = {
    data: {
      type: "FeatureCollection",
      features,
    },
  };

  const warningMessages: string[] = [];
  if (filteredCount > 0) {
    warningMessages.push(
      `${filteredCount} invalid feature(s) were filtered out from the data source`
    );
  }
  if (failedChunkCount > 0) {
    warningMessages.push(
      `${failedChunkCount} of ${totalChunkCount} chunk(s) failed to load from the data source`
    );
  }

  if (warningMessages.length > 0) {
    result.warning = {
      filteredCount,
      totalCount: totalFeaturesReceived,
      message: warningMessages.join("; "),
    };
    console.warn(`[ArcGIS] ${result.warning.message} (${url})`);
  }

  return result;
};

export interface Attachment {
  contentType: string;
  globalId: string;
  id: number;
  name: string;
  parentGlobalId: string;
  size: number;
  keywords?: string;
}

export const fetchAttachmentsFromArcgis = async (
  serverUrl: string,
  objectId: string | number,
  signal?: AbortSignal
): Promise<Attachment[]> => {
  const requestUrl = `${serverUrl}/${objectId}/attachments/?f=pjson`;
  const res = await fetch(requestUrl, { signal });
  const json = await parseArcgisJson<{ attachmentInfos?: Attachment[] }>(
    res,
    requestUrl
  );
  return Array.isArray(json.attachmentInfos) ? json.attachmentInfos : [];
};

export interface IUseArcgisOptions {
  countPerRequest?: number;
  pagination?: boolean;
  format?: string;
  signal?: AbortSignal;
}

const isAbortError = (err: unknown, signal: AbortSignal) =>
  signal.aborted || (err instanceof DOMException && err.name === "AbortError");

export const useArcgis = (
  url: string | string[],
  options?: IUseArcgisOptions
) => {
  const [data, setData] = useState<FeatureCollection | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const isUrlArray = Array.isArray(url);
  const urlKey = isUrlArray ? url.join("\0") : url;
  const countPerRequest = options?.countPerRequest;
  const pagination = options?.pagination;
  const format = options?.format;

  useEffect(() => {
    setWarning(null);
    setError(null);

    if (!urlKey) {
      setData(null);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    const fetchOptions: IUseArcgisOptions = {
      countPerRequest,
      pagination,
      format,
      signal: controller.signal,
    };

    setIsLoading(true);

    if (isUrlArray) {
      const urls = urlKey.split("\0").filter(Boolean);
      if (urls.length === 0) {
        setData(null);
        setIsLoading(false);
        return;
      }

      Promise.allSettled(
        urls.map((u) => fetchAllFromArcgis(u, fetchOptions))
      ).then((settledResults) => {
        if (controller.signal.aborted) return;

        const fulfilledResults: ArcgisResult[] = [];
        const errors: string[] = [];

        settledResults.forEach((settledResult, index) => {
          if (settledResult.status === "fulfilled") {
            fulfilledResults.push(settledResult.value);
          } else if (!isAbortError(settledResult.reason, controller.signal)) {
            const message =
              settledResult.reason instanceof Error
                ? settledResult.reason.message
                : String(settledResult.reason);
            console.error(
              `[ArcGIS] Failed to fetch data from ${urls[index]}:`,
              settledResult.reason
            );
            errors.push(message);
          }
        });

        const warnings = fulfilledResults
          .filter((r) => r.warning)
          .map((r) => r.warning!.message);
        if (warnings.length > 0) {
          setWarning(warnings.join("; "));
        }

        if (errors.length > 0) {
          setError(errors.join("; "));
        }

        if (fulfilledResults.length > 0) {
          setData({
            type: "FeatureCollection",
            features: fulfilledResults.reduce(
              (features, result) => [...features, ...result.data.features],
              [] as Feature[]
            ),
          });
        } else {
          setData(null);
        }

        setIsLoading(false);
      });
    } else {
      fetchAllFromArcgis(urlKey, fetchOptions)
        .then((result) => {
          if (controller.signal.aborted) return;

          if (result.warning) {
            setWarning(result.warning.message);
          }
          setData(result.data);
          setIsLoading(false);
        })
        .catch((err) => {
          if (isAbortError(err, controller.signal)) return;

          const message = err instanceof Error ? err.message : String(err);
          console.error(`[ArcGIS] Failed to fetch data from ${urlKey}:`, err);
          setError(message);
          setIsLoading(false);
        });
    }

    return () => {
      controller.abort();
    };
  }, [isUrlArray, urlKey, countPerRequest, pagination, format]);

  return {
    data,
    warning,
    error,
    isLoading,
  };
};

export const useArcgisAttachments = (
  url: string,
  objectId: string | number | null
) => {
  const [data, setData] = useState<Attachment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  useEffect(() => {
    setData(null);
    setError(null);

    if (!url || !objectId) {
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    setIsLoading(true);

    fetchAttachmentsFromArcgis(url, objectId, controller.signal)
      .then((fetchedData) => {
        if (controller.signal.aborted) return;
        setData(fetchedData);
        setIsLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err, controller.signal)) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          `[ArcGIS] Failed to fetch attachments from ${url}/${objectId}:`,
          err
        );
        setError(message);
        setIsLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [url, objectId]);

  return { data, error, isLoading };
};
