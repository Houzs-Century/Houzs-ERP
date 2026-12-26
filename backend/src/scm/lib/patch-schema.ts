import { z } from 'zod';

type WithoutDefault<T> = T extends z.ZodDefault<infer Inner extends z.ZodType> ? Inner : T;
type PatchShape<T extends z.ZodRawShape> = { [K in keyof T]: z.ZodOptional<WithoutDefault<T[K]> & z.ZodType> };

/**
 * The edit form of a create form: the same fields, each one optional. A field the edit did not send stays out
 * of the result. `.partial()` would fill it with the create form's default and overwrite the saved value.
 */
export function patchOf<T extends z.ZodRawShape>(create: z.ZodObject<T>): z.ZodObject<PatchShape<T>> {
  const fields = Object.entries(create.shape).map(([name, field]) => [
    name,
    (field instanceof z.ZodDefault ? field.unwrap() as z.ZodType : field as z.ZodType).optional(),
  ]);
  return z.object(Object.fromEntries(fields)) as unknown as z.ZodObject<PatchShape<T>>;
}
