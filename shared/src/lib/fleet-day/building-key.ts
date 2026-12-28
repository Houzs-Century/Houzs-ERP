/** Two companies keep their own warehouse record of one building under one name: same key = same building. */
export const buildingKey = (id: string, name: string | null | undefined): string => name?.trim().toUpperCase() || id;
