/**
 * The language a merchant's question is answered in: 20 English questions (numbers, ordinals, sizes, names), 20 Franco (Egyptian Arabic in Latin
 * letters) and 20 Arabic or mixed. One rule set decides all of them; no sentence is special-cased (review of #1352: "orders on the 2nd and 3rd of
 * December" was answered in Arabic, "bekam el tawseel le giza" in English).
 */
import { describe, expect, it } from 'vitest';
import { questionLocale } from '@api/smart-layer/ai-guard';

const EN = [
  'orders 2nd 3rd december',
  'shirt 2xl 3xl stock',
  'orders on the 2nd and 3rd of December',
  'stock of the 2xl and 3xl shirt',
  'sales between the 5th and 7th',
  'b2b and b2c orders this month',
  'price of Dahab Sora ring',
  'how many orders did I get on the 1st of January?',
  'show me the 3 best sellers',
  'what is the total of order ORD-TPOBKP-ESDNA',
  'how do I add a discount coupon?',
  'sales for the last 7 days',
  'how many customers do I have',
  'stock of the Echo Earrings',
  'orders from the 21st to the 25th',
  'what is the delivery price for Giza',
  'do you have size 42 in the black sneakers',
  'how much did I sell today?',
  'list my 10 latest orders',
  'is the 5kg bag of rice in stock',
  'what are my pending orders',
  'show the sales of 2026',
  'what was the price of Calm Rings Bracelet',
  'orders for the Dahab store yesterday',
];
const FRANCO = [
  'bekam el tawseel le giza',
  'fen el orders',
  'hal fi talabat gdeda',
  'ezay aghayar sorat el montag',
  'kam talab el naharda',
  'ezay a3mel kod khasm',
  'a3ml eh 3ashan azawed el makhzoun',
  'talabat embare7 kam',
  'ezzay a3mel domain le el store',
  'eh el mabee3at el shahr da',
  'ana 3ayez a3raf se3r el montag',
  'fen el talab raqam 12',
  'momken a3raf kam 3ameel 3andy',
  'delwa2ty fi kam talab mo3alaka',
  'bekam el shahn le el eskandareya',
  'ezay a3mel refund le talab',
  'el makhzoun bta3 el 2xl kam',
  'a2dar a3ml eh fi el talabat el gedida',
  'talab 3 mawgood lessa',
  'lesa fi talabat mo3alaka',
  'bokra hayfdal kam talab',
];
const AR = [
  'كام طلب النهارده؟',
  'ازاي اضيف كوبون خصم',
  'مبيعات امبارح كام',
  'الطلبات من 2 لـ 3 ديسمبر',
  'عايز اعرف سعر الخاتم الدهب',
  'سعر شحن الجيزة بكام',
  'فين الطلب رقم 12',
  'orders النهارده كام',
  'عايز أعرف price المنتج ده',
  'ايه حالة الطلب ORD-TPOBKP-ESDNA',
  'مخزون القميص 2xl',
  'هل في طلبات جديدة؟',
  'ازاي اغير صورة المنتج',
  'كام عميل عندي',
  'اعمل ايه في b2b',
  'المبيعات من 5 لـ 7 ديسمبر',
  'الأسعار عندكم ايه',
  'ازاي اربط الدومين بتاعي',
  'show orders وكمان المبيعات',
  'ايه المنتجات اللي ناقصة',
];

describe('question language: one rule set, 60+ short real-looking questions', () => {
  for (const q of EN) it(`EN: ${q}`, () => expect(questionLocale(q, 'ar')).toBe('en'));
  for (const q of FRANCO) it(`Franco: ${q}`, () => expect(questionLocale(q, 'en')).toBe('ar'));
  for (const q of AR) it(`AR: ${q}`, () => expect(questionLocale(q, 'en')).toBe('ar'));
  it('an English question with an Arabic product name stays English; a lone digit or emoji follows the UI language', () => {
    expect(questionLocale('what is the price of خاتم دهب', 'ar')).toBe('en');
    expect(questionLocale('2026', 'ar')).toBe('ar');
    expect(questionLocale('👍', 'en')).toBe('en');
  });
});
