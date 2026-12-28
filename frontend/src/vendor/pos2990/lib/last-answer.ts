/** The POS opens with the catalogue it kept from the last visit; the ERP keeps none, so what it has is always today's. */
export const isLastAnswer = (_updatedAt: number | undefined): boolean => false;
