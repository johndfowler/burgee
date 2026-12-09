import { SAMPLE_RECORDED_SPANS } from "@/lib/sample-spans";

export async function GET(): Promise<Response> {
  return Response.json(
    {
      fixture: "fx-0.0.19-via-burgee",
      spans: SAMPLE_RECORDED_SPANS,
    },
    {
      headers: {
        "cache-control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
