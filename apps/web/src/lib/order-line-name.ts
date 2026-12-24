import { pickLocalizedName } from '../templates/shared/display-helpers';

/**
 * The product name of an order line in the page's language, by the order page's rule: Arabic pages use the product's Arabic
 * name, else the name kept on the order; other pages use the product's name, else the name kept on the order.
 */
export function orderLineName(
  item: { productName?: string | null; product?: { name?: string; nameAr?: string | null } | null },
  language: string
): string | undefined {
  const isArabic = language === 'ar';
  const name = (isArabic ? item.productName : item.product?.name) || item.productName;
  return pickLocalizedName(
    { name: name || item.product?.name, nameAr: item.product?.nameAr },
    isArabic
  );
}
