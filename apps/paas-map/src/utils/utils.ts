import { Feature, FeatureCollection } from "geojson";
import intersect from "@turf/intersect";
import booleanIntersects from "@turf/boolean-intersects";
import area from "@turf/area";
import { Polygon, Point } from "@turf/helpers";

const zoneMapping = {
  SM1: "SM1",
  NM1a: "NM1",
  RU1: "RU1",
  RA1: "RA1",
  "PE1-Dvory IV": "PE1",
} as { [key: string]: string };

const EMPTY_POLYGON_COLLECTION: FeatureCollection<Polygon> = {
  type: "FeatureCollection",
  features: [],
};

const SOURCE_ID_OFFSETS = {
  zones: 1_000_000,
  assistants: 2_000_000,
  branches: 3_000_000,
  parkomats: 4_000_000,
  partners: 5_000_000,
  parkingLots: 6_000_000,
  udr: 7_000_000,
  odp: 8_000_000,
} as const;

export const getIntersectionOfFeatureFromFeatures = (
  feature: Feature<Polygon | Point>,
  featureCollection: FeatureCollection<Polygon>,
) => {
  const availableFeatures = featureCollection?.features ?? [];
  if (!feature?.geometry || availableFeatures.length === 0) {
    return null;
  }

  for (const availableFeature of availableFeatures) {
    if (!availableFeature?.geometry) {
      continue;
    }

    try {
      if (feature.geometry.type === "Polygon") {
        const intersection = intersect(availableFeature.geometry, feature as Feature<Polygon>);

        if (!intersection) {
          continue;
        }

        if (area(intersection) > area(feature) / 2) {
          return availableFeature;
        }
      }

      if (feature.geometry.type === "Point" && booleanIntersects(availableFeature, feature)) {
        return availableFeature;
      }
    } catch {
      continue;
    }
  }
  return null;
};

export const addZonePropertyToLayer = (
  featureCollection: FeatureCollection<Polygon | Point>,
  zonesCollection: FeatureCollection<Polygon>,
) => ({
  ...featureCollection,
  features: featureCollection.features.map((feature) => {
    return {
      ...feature,
      properties: {
        ...feature.properties,
        zone: getIntersectionOfFeatureFromFeatures(feature, zonesCollection)?.properties?.zone,
      },
    };
  }),
});

export interface ProcessDataOptions {
  rawAssistantsData?: FeatureCollection | null;
  rawParkomatsData?: FeatureCollection | null;
  rawPartnersData?: FeatureCollection | null;
  rawParkingLotsData?: FeatureCollection | null;
  rawBranchesData?: FeatureCollection | null;
  rawUdrData?: FeatureCollection<any> | null;
  rawOdpData?: FeatureCollection<any> | null;
  rawZonesData?: FeatureCollection<any> | null;
}

export const processData = ({
  rawZonesData,
  rawAssistantsData,
  rawParkomatsData,
  rawPartnersData,
  rawParkingLotsData,
  rawBranchesData,
  rawUdrData,
  rawOdpData,
}: ProcessDataOptions) => {
  const zonesData: FeatureCollection<Polygon> | null = rawZonesData
    ? {
        type: "FeatureCollection",
        features: [
          ...(rawZonesData.features ?? []).map((feature, index) => {
            const layer = "zones";
            return {
              ...feature,
              id: SOURCE_ID_OFFSETS.zones + index + 1,
              properties: {
                ...feature.properties,
                layer,
                zone: zoneMapping[feature.properties?.Kod_parkovacej_karty],
              },
            } as Feature<Polygon>;
          }),
        ].filter((z) => z.properties?.zone && z.properties.Dátum_spustenia),
      }
    : null;

  const zonesForIntersection = zonesData ?? EMPTY_POLYGON_COLLECTION;

  const hasAnyMarkersSource = Boolean(
    rawAssistantsData ||
      rawBranchesData ||
      rawParkomatsData ||
      rawPartnersData ||
      rawParkingLotsData,
  );

  const markersData: FeatureCollection | null = hasAnyMarkersSource
    ? addZonePropertyToLayer(
        {
          type: "FeatureCollection",
          features: [
            /*
            ASSISTNANTS
          */
            ...(rawAssistantsData?.features ?? [])
              .map((feature, index) => {
                const kind = "assistants";
                const icon = "assistant";
                return {
                  ...feature,
                  id: SOURCE_ID_OFFSETS.assistants + index + 1,
                  properties: {
                    ...feature.properties,
                    kind,
                    icon,
                  },
                } as Feature;
              })
              .filter((f) => f.properties?.["web"] === "ano"),

            /*
            BRANCHES
          */
            ...(rawBranchesData?.features ?? []).map((feature, index) => {
              const kind = "branches";
              const icon = "branch";
              return {
                ...feature,
                id: SOURCE_ID_OFFSETS.branches + index + 1,
                properties: {
                  ...feature.properties,
                  kind,
                  icon,
                },
              } as Feature;
            }),

            /*
            PARKOMATS
          */
            ...(rawParkomatsData?.features ?? [])
              .map((feature, index) => {
                const kind = "parkomats";
                const icon = "parkomat";
                return {
                  ...feature,
                  id: SOURCE_ID_OFFSETS.parkomats + index + 1,
                  properties: {
                    ...feature.properties,
                    kind,
                    icon,
                  },
                } as Feature;
              })
              .filter((f) => f.properties?.["Web"] === "ano"),

            /*
            PARTNERS
          */
            ...(rawPartnersData?.features ?? [])
              .map((feature, index) => {
                const kind = "partners";
                const icon = "partner";
                return {
                  ...feature,
                  id: SOURCE_ID_OFFSETS.partners + index + 1,
                  properties: {
                    ...feature.properties,
                    kind,
                    icon,
                  },
                } as Feature;
              })
              .filter((f) => f.properties?.["web"] === "ano"),

            /*
            PARKING LOTS
          */
            ...(rawParkingLotsData?.features ?? [])
              .map((feature, index) => {
                const type =
                  feature.properties?.["Typ_en"] == "P+R"
                    ? "p-plus-r"
                    : feature.properties?.["Typ_en"] == "garage"
                    ? "garage"
                    : "parking-lot";

                const kind =
                  type == "p-plus-r" ? "p-plus-r" : type == "garage" ? "garages" : "parking-lots";
                const icon = type;
                return {
                  ...feature,
                  id: SOURCE_ID_OFFSETS.parkingLots + index + 1,
                  properties: {
                    ...feature.properties,
                    kind,
                    icon,
                  },
                } as Feature;
              })
              .filter((f) => f.properties?.["web"] === "ano"),
          ],
        } as FeatureCollection<Point>,
        zonesForIntersection,
      )
    : null;

  const udrData: FeatureCollection | null = rawUdrData
    ? addZonePropertyToLayer(
        {
          type: "FeatureCollection",
          features: [
            ...(rawUdrData.features ?? [])
              .map((feature, index) => {
                const layer = "visitors";
                return {
                  ...feature,
                  id: SOURCE_ID_OFFSETS.udr + index + 1,
                  properties: {
                    ...feature.properties,
                    layer,
                  },
                } as Feature;
              })
              .filter(
                (f) =>
                  (f.properties?.["web"] === "ano" || f.properties?.["web"] === "ano - planned") &&
                  (f.properties?.["status"] === "active" || f.properties?.["status"] === "planned"),
              ),
          ],
        } as FeatureCollection<Polygon>,
        zonesForIntersection,
      )
    : null;

  const odpData: FeatureCollection | null = rawOdpData
    ? ({
        type: "FeatureCollection",
        features: [
          ...(rawOdpData.features ?? [])
            .map((feature, index) => {
              const layer = "residents";
              return {
                ...feature,
                id: SOURCE_ID_OFFSETS.odp + index + 1,
                properties: {
                  ...feature.properties,
                  layer,
                  zone: feature.properties?.Kod_parkovacej_zony,
                },
              } as Feature;
            })
            .filter(
              (f) =>
                f.properties?.["Status"] === "active" || f.properties?.["Status"] === "planned",
            ),
        ],
      } as FeatureCollection<Polygon>)
    : null;

  return {
    markersData,
    udrData,
    zonesData,
    odpData,
  };
};
