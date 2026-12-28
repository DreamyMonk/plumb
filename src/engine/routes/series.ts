import { z } from "zod";

/** The series every time-based request works on: a table or metric over a date column. */
export const seriesBody = z.object({
  table: z.string(),
  dateColumn: z.string(),
  valueColumn: z.string().nullish(),
  agg: z.enum(["sum", "avg", "count"]),
  metric: z.string().nullish(),
  grain: z.enum(["day", "week", "month", "quarter", "year"]).nullish(),
});
