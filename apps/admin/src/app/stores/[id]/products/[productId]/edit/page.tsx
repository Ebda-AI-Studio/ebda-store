'use client';

import { useState, useEffect, useMemo, useRef, useCallback, Fragment, type ReactNode } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { SearchTermsField } from '@/components/SearchTermsField';
import { useProductSections, sectionDomId, type SectionId } from './_components/useProductSections';
import { SlugField } from './_components/SlugField';
import { isValidProductSlug, savedSlugIfChanged, slugForUpdate } from './_components/slug-field';
import { Badge, Input, Select, useToast } from '@ebda/ui';
import { ErrorState } from '@/components/ErrorState';
import { Sparkles } from 'lucide-react';
import { Disclosure } from '@/components/ui/Disclosure';
import { BilingualField } from '@/components/ui/BilingualField';
import { navItemClasses } from '@/components/ui/tokens';
import { primaryContentLang } from '@/lib/primary-content-lang';
import { Button, buttonVariants } from '@/components/ui/Button';
import { ViewInStoreLink } from './_components/ViewInStoreLink';
import { StickySaveBar } from '@/components/StickySaveBar';
import { useConfirm } from '@/hooks/useConfirm';
import { ProductInfoSections, ProductSidebar } from '../_components/ProductInfoSections';
import { Product3dModelCard } from '../_components/Product3dModelCard';
import { RowActions } from '@/components/RowActions';
import {
  productPhotoHintValues,
  type TemplateId,
  applyDiscount,
  computeDiscountAmount,
  deriveDiscountInput,
  formatPrice,
  minorToDecimalString,
  roundToMinor,
  DECIMAL_INPUT,
  WHOLE_INPUT,
  REGION,
  type ProductFact,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { useLocale } from 'next-intl';
import { productPhotoGuidance } from '@/lib/product-photo-guidance';

type DiscountTypeUI = 'none' | 'percentage' | 'fixed';
import Link from 'next/link';
import { AdminLayout } from '../../../../../../components/AdminLayout';
import { MultiImageUpload } from '../../../../../../components/ImageUpload';
import { AITranslateMissingButton } from '../../../../../../components/AITranslateMissingButton';
import { useAuth } from '../../../../../../lib/auth';
import { apiGet, apiPost, apiPut, apiDelete } from '../../../../../../lib/api';
import {
  barcodeField,
  parentStockField,
  productTextFields,
} from '../../../../../../lib/product-payload';
import {
  majorNumber,
  numberFieldProblem,
  percentNumber,
} from '../../../../../../lib/number-fields';
import { sanitizeReturnTo, returnToShowing } from '../../../../../../lib/return-to';
import { EditSidebar } from './_components/EditSidebar';
import { ProductFaqSection, type ProductFaqSectionHandle } from './_components/ProductFaqSection';
import { SizesAndOptionsCard, type SizesCardHandle } from './_components/SizesAndOptionsCard';
import { AiFieldBadge } from './_components/AiFieldBadge';
import { ReplaceHistory } from '../../../../../../components/ai/ReplaceHistory';
import { BalanceDescriptionButton } from './_components/BalanceDescriptionButton';
import { FactsCard } from './_components/FactsCard';
import { FulfilmentCard, LEAD_TIME_MAX } from './_components/FulfilmentCard';
import { GoldPricingCard } from './_components/GoldPricingCard';
import { WholesalePricingCard } from './_components/WholesalePricingCard';
import type { SizeChartOption } from '@/components/SizeChartSelect';
import {
  PersonalisationCard,
  EMPTY_PERSONALISATION,
  personalisationForm,
  personalisationPayload,
  type PersonalisationForm,
} from './_components/PersonalisationCard';
import {
  aeoAnswerIsEmpty,
  applyAiLanguagePair,
  applyAiSeoSuggestion,
} from '../../../seo/language-guard';
import { queueFlashToast } from '@/lib/flash-toast';

interface Product {
  id: string;
  storeId: string;
  name: string;
  nameAr?: string;
  slug: string;
  description?: string;
  descriptionAr?: string;
  /** Short 1-2 sentence blurb — written by the bulk-ai-excerpt sweep or manually. */
  excerpt?: string;
  excerptAr?: string;
  price: number;
  /** Gold-rate pricing (B5): the price is the repricer's; the form never sends it. */
  pricingMode?: 'fixed' | 'gold_rate' | null;
  goldKarat?: number | null;
  goldWeightMg?: number | null;
  makingChargeType?: 'fixed' | 'per_gram' | null;
  makingChargeValue?: number | null;
  goldMarginBps?: number | null;
  compareAtPrice?: number | null;
  costPrice?: number | null;
  /** B2B (owned by WholesalePricingCard, not by this form). */
  moq?: number | null;
  audience?: 'public' | 'wholesale_only';
  discountType?: 'percentage' | 'fixed' | null;
  discountValue?: number | null;
  sku?: string;
  /** BARCODE-1: what the scan page looks up. */
  barcode?: string | null;
  inventory: number;
  /** The product has sizes: its stock lives on them and this page never writes the parent column. */
  hasVariants?: boolean;
  lowStockThreshold?: number;
  /** Made-to-order business days; null = ready to ship. */
  leadTimeDays?: number | null;
  /** Own size chart; null = inherit the category's. */
  sizeChartId?: string | null;
  status: string;
  isFeatured: boolean;
  isNew: boolean;
  isBestSeller: boolean;
  /** Merchant-authored product card badge (EN / AR). null = no badge. */
  badgeLabel?: string | null;
  badgeLabelAr?: string | null;
  searchTerms?: string | null;
  /** Spec rows (fabric, care, karat...). */
  facts?: ProductFact[];
  /** PDP personalisation field config (PersonalisationConfig); null = off. */
  personalisation?: unknown;
  categories: { categoryId: string; category: { id: string; name: string } }[];
  images: { id: string; url: string; alt?: string; position: number }[];
  store: { id: string; name: string; slug: string };
  /** AI-first autofill provenance map over the AI-writable fields. */
  aiFieldSources?: Record<string, 'ai' | 'human'>;
}

interface Category {
  id: string;
  name: string;
  nameAr?: string;
}

/**
 * The price and discount columns a save writes, from the regular price and the discount fields: the price AFTER the discount
 * (what the shop charges), the old price to strike through, and the discount as the API stores it. `null` clears a column.
 */
function deriveDiscountedPrice(
  regularPriceFils: number,
  discountType: DiscountTypeUI,
  discountValue: string
) {
  let finalPrice = regularPriceFils;
  let finalCompareAtPrice: number | null = null;
  let apiDiscountType: 'percentage' | 'fixed' | null = null;
  let apiDiscountValue: number | null = null;
  if (discountType !== 'none' && discountValue !== '') {
    if (discountType === 'percentage') {
      const pct = percentNumber(discountValue);
      if (Number.isFinite(pct) && pct > 0) {
        const basisPoints = Math.round(pct * 100);
        const result = applyDiscount(regularPriceFils, 'percentage', basisPoints);
        finalPrice = result.price;
        finalCompareAtPrice = result.compareAtPrice;
        apiDiscountType = 'percentage';
        apiDiscountValue = basisPoints;
      }
    } else {
      const fixedFils = roundToMinor(majorNumber(discountValue));
      if (Number.isFinite(fixedFils) && fixedFils > 0) {
        const result = applyDiscount(regularPriceFils, 'fixed', fixedFils);
        finalPrice = result.price;
        finalCompareAtPrice = result.compareAtPrice;
        apiDiscountType = 'fixed';
        apiDiscountValue = fixedFils;
      }
    }
  }
  return { finalPrice, finalCompareAtPrice, apiDiscountType, apiDiscountValue };
}

export default function EditProductPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAuthenticated } = useAuth();
  const storeId = params?.id as string;
  const productId = params?.productId as string;
  const t = useT('products.edit');
  const tSections = useT('products.edit.sections');
  const tSizes = useT('products.edit.sizes');
  const tFields = useT('products.edit.fields');
  const tFacts = useT('products.edit.facts');
  const tFulfil = useT('products.edit.fulfilment');
  const tPersonal = useT('products.edit.personalisation');
  const tStatusOptions = useT('products.edit.statusOptions');
  const tSeo = useT('products.edit.seoSection');
  const locale = useLocale();
  const toast = useToast();
  const askConfirm = useConfirm();
  // The old read-only product page is folded in here as the "overview" tab (UX:PE-3); the old URL redirects to it.
  const [tab, setTab] = useState<'edit' | 'overview'>(
    searchParams.get('tab') === 'overview' ? 'overview' : 'edit'
  );
  const tTabs = useT('products.edit.tabs');
  const tDetail = useT('products.detail');
  const statusBadge = (status: string) => (
    <Badge variant={status === 'active' ? 'default' : 'secondary'}>
      {tDetail(`status.${status}` as 'status.active')}
    </Badge>
  );
  const deleteProduct = async () => {
    if (!product) return;
    const ok = await askConfirm({
      object: t('deleteDialog.object', { name: product.name }),
      consequence: t('deleteDialog.consequence'),
      confirmLabel: t('deleteDialog.confirmLabel'),
    });
    if (!ok) return;
    const { error: delError } = await apiDelete(`/api/v1/stores/${storeId}/products/${product.id}`);
    if (delError) {
      toast.error(t('deleteDialog.failed'));
      return;
    }
    toast.success(t('deleteDialog.done'));
    router.push(returnTo);
  };
  const formRef = useRef<HTMLFormElement>(null);
  const [storeHost, setStoreHost] = useState<{ slug: string; domain?: string | null } | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  /** Arrived from the create flow: show the one next step (variants). */
  const justCreated = searchParams.get('created') === '1';

  // Plain products-list URL — the fallback whenever `returnTo` is absent or
  // doesn't point back into this store's product list (open-redirect guard).
  const plainProductsUrl = `/stores/${storeId}/products`;
  const returnTo = useMemo(
    () => sanitizeReturnTo(searchParams.get('returnTo'), plainProductsUrl),
    [searchParams, plainProductsUrl]
  );

  const [product, setProduct] = useState<Product | null>(null);
  // Local mirror of the product's AI-provenance map. Kept in state so the
  // "✨ Switch to AI" hand-back flips a field's chip to "✨ AI" live without
  // a reload.
  const [aiSources, setAiSources] = useState<Record<string, 'ai' | 'human'>>({});
  const [categories, setCategories] = useState<Category[]>([]);
  const [sizeCharts, setSizeCharts] = useState<SizeChartOption[]>([]);
  // The store's tax basis, only to label the wholesale price fields (null = tax off / unknown).
  const [vatBasis, setVatBasis] = useState<'inclusive' | 'exclusive' | null>(null);
  const [taxError, setTaxError] = useState<string | null>(null);
  const [taxKey, setTaxKey] = useState(0);
  useEffect(() => {
    void (async () => {
      const { data, error } = await apiGet<{
        settings: { taxEnabled: boolean; taxIncludedInPrice: boolean };
      }>(`/api/v1/stores/${storeId}/tax/settings`);
      // 403: the tax settings are not open to this person; the label is then left out
      setTaxError(error && error.status !== 403 ? error.message : null);
      const tax = data?.settings;
      setVatBasis(tax?.taxEnabled ? (tax.taxIncludedInPrice ? 'inclusive' : 'exclusive') : null);
    })();
  }, [storeId, taxKey]);
  /** Template of the store — used to show per-theme recommended upload sizes. */
  const [storeTemplate, setStoreTemplate] = useState<TemplateId | undefined>();
  /** The store's default language decides which language of every bilingual field comes first (B7.1). */
  const [storeSettings, setStoreSettings] = useState<{ defaultLanguage?: string } | null>(null);
  const primaryLang = primaryContentLang({ settings: storeSettings }, locale);
  const { open: sectionOpen, setSectionOpen, applyDefaults, reveal } = useProductSections();
  const defaultsAppliedFor = useRef<string | null>(null);
  const formHydratedFor = useRef<string | null>(null);
  const tSummary = useT('products.edit.summary');
  const tBf = useT('components.bilingualField');
  const tGold = useT('goldRates.card');
  const tWholesale = useT('wholesale.pricing');
  const [nameError, setNameError] = useState<string | null>(null);
  const [images, setImages] = useState<string[]>([]);
  // Spec rows live beside formData (an array, not a string field); the page's
  // PUT is the single writer, FactsCard only edits this state.
  const [facts, setFacts] = useState<ProductFact[]>([]);
  // Same single-writer shape: PersonalisationCard edits this, the PUT sends it.
  const [personalisation, setPersonalisation] =
    useState<PersonalisationForm>(EMPTY_PERSONALISATION);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Distinguish a 404 from a transient load failure so the empty-state below
  // can show a "this product no longer exists" copy + back CTA instead of a
  // generic error.
  const [notFound, setNotFound] = useState(false);
  // Bumped by "Try again": a load that failed (lost connection, aborted) is simply run again.
  const [reloadKey, setReloadKey] = useState(0);

  const [formData, setFormData] = useState({
    name: '',
    nameAr: '',
    slug: '',
    description: '',
    descriptionAr: '',
    excerpt: '',
    excerptAr: '',
    /** Regular (RRP) price as EGP string. Derived from product on load via deriveDiscountInput. */
    price: '',
    // Cost-of-goods. Used for profit reporting (price - costPrice = margin)
    // and snapshotted onto OrderItem at sale time. Stored in piastres on the
    // server, displayed/edited as EGP in the form.
    costPrice: '',
    sku: '',
    barcode: '',
    inventory: '',
    // Per-product low-stock threshold — drives the LOW STOCK badge + alerts.
    lowStockThreshold: '',
    // Made-to-order business days as the raw input string; '' = ready to ship (sent as null).
    leadTimeDays: '',
    // Own size chart id; '' = inherit the category's (sent as null).
    sizeChartId: '',
    status: 'draft',
    isFeatured: false,
    isNew: false,
    isBestSeller: false,
    badgeLabel: '',
    badgeLabelAr: '',
    searchTerms: '',
    category: '',
    metaTitle: '',
    metaTitleAr: '',
    metaDescription: '',
    metaDescriptionAr: '',
    metaDescriptionAeo: '',
    metaDescriptionAeoAr: '',
  });

  // Discount state — separate from formData since type is a union, not string.
  const [discountType, setDiscountType] = useState<DiscountTypeUI>('none');
  /** Discount value string: "12.5" for percentage (%), or EGP decimal for fixed. */
  const [discountValue, setDiscountValue] = useState('');

  const [seoGenerating, setSeoGenerating] = useState(false);
  const [seoMessage, setSeoMessage] = useState<string | null>(null);
  // "Generate with AI" also drafts FAQs — reuses ProductFaqSection's own
  // draft-endpoint call + review-before-save UX via an imperative handle
  // instead of duplicating the FAQ save/draft logic here.
  const faqSectionRef = useRef<ProductFaqSectionHandle>(null);
  // The sizes card saves its own rows (price, stock, order) through this handle, inside this page's one Save.
  const sizesRef = useRef<SizesCardHandle>(null);
  const [sizesDirty, setSizesDirty] = useState(false);
  // The stock of a product without sizes as the merchant SAW it: a change is sent against it (and only when it changed).
  const [seenInventory, setSeenInventory] = useState(0);
  const [photosFailed, setPhotosFailed] = useState(0);
  // A photo still uploading is not in `images` yet: Save says so instead of leaving it out, silently.
  const [photosBusy, setPhotosBusy] = useState(false);
  const [sizesSummary, setSizesSummary] = useState<{ count: number; stock: number } | null>(null);

  const statuses = useMemo(
    () => [
      { value: 'draft', label: tStatusOptions('draft') },
      { value: 'active', label: tStatusOptions('active') },
      { value: 'archived', label: tStatusOptions('archived') },
    ],
    [tStatusOptions]
  );

  useEffect(() => {
    async function fetchProductAndCategories() {
      if (!isAuthenticated || !storeId || !productId) return;

      try {
        // A re-run for a product already on screen refreshes quietly: the skeleton would unmount the form (and any upload).
        if (formHydratedFor.current !== productId) setLoading(true);
        setNotFound(false);
        setError(null);

        const [productResult, categoriesResult, storeResult, sizeChartsResult] = await Promise.all([
          apiGet<{ product?: Product } & Product>(
            `/api/v1/stores/${storeId}/products/${productId}`
          ),
          apiGet<{ categories: Category[] }>(`/api/v1/stores/${storeId}/categories`),
          // Fetch store template for per-theme upload-size hint (non-critical).
          apiGet<{
            store: { template?: TemplateId; settings?: { defaultLanguage?: string } | null };
          }>(`/api/v1/admin/stores/${storeId}`),
          // Size-guide picker options (non-critical: the picker just lists none on failure).
          apiGet<{ sizeCharts: SizeChartOption[] }>(`/api/v1/stores/${storeId}/size-charts`),
        ]);
        setSizeCharts(sizeChartsResult.data?.sizeCharts ?? []);
        if (storeResult.data?.store?.template) {
          setStoreTemplate(storeResult.data.store.template);
        }
        setStoreSettings(storeResult.data?.store?.settings ?? null);
        const st = (storeResult.data?.store ?? null) as {
          slug?: string;
          domain?: string | null;
        } | null;
        if (st?.slug) setStoreHost({ slug: st.slug, domain: st.domain });

        if (categoriesResult.data?.categories) {
          setCategories(categoriesResult.data.categories);
        } else {
          setCategories([]);
        }

        const { data, error: apiError } = productResult;

        if (apiError) {
          if (apiError.status === 404) {
            setNotFound(true);
            setError(t('notFound'));
          } else {
            setError(t('loadFailed'));
          }
          return;
        }

        const p = data?.product || data;
        if (!p) {
          setError(t('loadFailed'));
          return;
        }
        setProduct(p);
        setAiSources(((p as Product).aiFieldSources as Record<string, 'ai' | 'human'>) ?? {});
        // The form is filled from the server ONCE per product. This effect runs again when `t` changes; a second fill would
        // put the older server copy over what the merchant has changed since (photos chosen, texts, status).
        if (formHydratedFor.current === p.id) return;
        formHydratedFor.current = p.id;
        setSeenInventory(p.inventory ?? 0);

        if (p.images?.length) {
          setImages(
            [...p.images]
              .sort((a: { position: number }, b: { position: number }) => a.position - b.position)
              .map((img: { url: string }) => img.url)
          );
        }

        // Derive the regular price + discount fields from the stored product.
        const derived = deriveDiscountInput({
          price: p.price,
          compareAtPrice: p.compareAtPrice ?? null,
          discountType: p.discountType ?? null,
          discountValue: p.discountValue ?? null,
        });

        setFacts(Array.isArray(p.facts) ? p.facts : []);
        // Once per product: the effect re-runs when `t` changes, and that must not collapse what the merchant opened.
        if (defaultsAppliedFor.current !== p.id) {
          defaultsAppliedFor.current = p.id;
          applyDefaults({
            hasFacts: Array.isArray(p.facts) && p.facts.length > 0,
            goldOn: p.pricingMode === 'gold_rate',
          });
        }
        setPersonalisation(personalisationForm(p.personalisation));
        setFormData({
          name: p.name || '',
          nameAr: p.nameAr || '',
          slug: p.slug || '',
          description: p.description || '',
          descriptionAr: p.descriptionAr || '',
          excerpt: (p as Product & { excerpt?: string }).excerpt || '',
          excerptAr: (p as Product & { excerptAr?: string }).excerptAr || '',
          // Show the regular (RRP) price, not the discounted price.
          price: derived.regularPrice ? minorToDecimalString(derived.regularPrice) : '',
          costPrice: p.costPrice ? minorToDecimalString(p.costPrice) : '',
          sku: p.sku || '',
          barcode: p.barcode || '',
          inventory: String(p.inventory ?? 0),
          lowStockThreshold:
            p.lowStockThreshold === undefined || p.lowStockThreshold === null
              ? ''
              : String(p.lowStockThreshold),
          leadTimeDays:
            p.leadTimeDays === undefined || p.leadTimeDays === null ? '' : String(p.leadTimeDays),
          sizeChartId: p.sizeChartId ?? '',
          status: p.status || 'draft',
          isFeatured: p.isFeatured || false,
          isNew: p.isNew || false,
          isBestSeller: p.isBestSeller || false,
          badgeLabel: p.badgeLabel || '',
          badgeLabelAr: p.badgeLabelAr || '',
          searchTerms: p.searchTerms || '',
          category: p.categories?.[0]?.categoryId || p.categories?.[0]?.category?.id || '',
          metaTitle: (p as Product & { metaTitle?: string }).metaTitle || '',
          metaTitleAr: (p as Product & { metaTitleAr?: string }).metaTitleAr || '',
          metaDescription: (p as Product & { metaDescription?: string }).metaDescription || '',
          metaDescriptionAr:
            (p as Product & { metaDescriptionAr?: string }).metaDescriptionAr || '',
          metaDescriptionAeo:
            (p as Product & { metaDescriptionAeo?: string }).metaDescriptionAeo || '',
          metaDescriptionAeoAr:
            (p as Product & { metaDescriptionAeoAr?: string }).metaDescriptionAeoAr || '',
        });

        // Pre-populate discount controls from derived input.
        setDiscountType(derived.type);
        if (derived.type === 'percentage') {
          // stored as basis points → display as decimal percent (12.5).
          setDiscountValue(String(derived.value / 100));
        } else if (derived.type === 'fixed') {
          // stored as piastres → display as EGP.
          setDiscountValue(minorToDecimalString(derived.value));
        } else {
          setDiscountValue('');
        }
      } catch {
        setError(t('loadFailed'));
      } finally {
        setLoading(false);
      }
    }

    fetchProductAndCategories();
  }, [productId, storeId, isAuthenticated, t, applyDefaults, reloadKey]);

  // StickySaveBar (rule 5): dirty = anything differs from the snapshot taken once the product finished loading.
  const snapshot = JSON.stringify([
    formData,
    discountType,
    discountValue,
    images,
    facts,
    personalisation,
  ]);
  const [baseline, setBaseline] = useState<string | null>(null);
  useEffect(() => {
    if (!loading && product && baseline === null) setBaseline(snapshot);
  }, [loading, product, baseline, snapshot]);
  // The sizes card follows the price the shop CHARGES (after a discount), not the regular price typed above it.
  const effectivePriceMajor = useMemo(() => {
    const n = majorNumber(formData.price);
    if (!Number.isFinite(n) || n < 0) return formData.price;
    return minorToDecimalString(
      deriveDiscountedPrice(roundToMinor(n), discountType, discountValue).finalPrice
    );
  }, [formData.price, discountType, discountValue]);
  const dirty = (baseline !== null && snapshot !== baseline) || sizesDirty;
  const resetForm = useCallback(() => {
    if (baseline === null) return;
    const [f, dt, dv, im, fa, pe] = JSON.parse(baseline);
    setFormData(f);
    setDiscountType(dt);
    setDiscountValue(dv);
    setImages(im);
    setFacts(fa);
    setPersonalisation(pe);
    setPriceError(null);
  }, [baseline]);

  const updateField = (field: string, value: string | boolean) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  // Hand-back-to-AI callback: the API has already regenerated + saved the
  // field, so write the fresh value into the form and flip its provenance
  // chip to "✨ AI" locally.
  const handleAiReset = (field: string, value: string | null) => {
    updateField(field, value ?? '');
    setAiSources(prev => ({ ...prev, [field]: 'ai' }));
  };

  // Four-field balance/revert callback: the balance or revert endpoint returns
  // fresh values for ALL four name+description fields. Update all four form
  // inputs and flip their provenance chips to "ai" so the ✨ AI chips render.
  const handleBalanced = (
    nameEn: string,
    nameAr: string,
    descriptionEn: string,
    descriptionAr: string
  ) => {
    setFormData(prev => ({
      ...prev,
      name: nameEn,
      nameAr,
      description: descriptionEn,
      descriptionAr,
    }));
    setAiSources(prev => ({
      ...prev,
      name: 'ai',
      nameAr: 'ai',
      description: 'ai',
      descriptionAr: 'ai',
    }));
  };

  /**
   * "Generate with AI" — fills SEO meta, AEO meta, AND drafts FAQs in one
   * action (the merchant-reported gap: it used to only touch SEO). Calls
   * all three AI endpoints; partial-failure tolerant — if one call fails
   * the other two still apply, and the failure is reported in seoMessage
   * rather than aborting the whole action. FAQ drafting reuses
   * ProductFaqSection's own draft-endpoint call (via imperative handle) so
   * the review-before-save UX (accept/discard per row) isn't duplicated
   * here — FAQs are never auto-persisted, matching fill-empty/overwrite
   * mode only applying to the meta text fields.
   */
  async function generateAiContent(mode: 'fill-empty' | 'overwrite') {
    if (!product) return;
    setSeoMessage(null);
    setSeoGenerating(true);
    const failures: string[] = [];
    try {
      // Promise.allSettled (NOT all) so a REJECTED call can't abort the others —
      // apiPost resolves {data,error} without throwing, but the FAQ handle's
      // generateWithAi() can throw, and Promise.all would have rejected on it and
      // discarded already-succeeded SEO/AEO writes. This is what makes the action
      // genuinely partial-failure tolerant.
      const settled = await Promise.allSettled([
        apiPost<{
          suggestion: {
            title: string;
            titleAr: string;
            description: string;
            descriptionAr: string;
            keywords: string[];
          };
        }>(`/api/v1/stores/${storeId}/ai/seo`, { kind: 'product', id: product.id }),
        apiPost<{ aeo: { en: string; ar: string } }>(
          `/api/v1/stores/${storeId}/ai/product-meta-aeo`,
          { productId: product.id }
        ),
        faqSectionRef.current?.generateWithAi() ?? Promise.resolve(true),
      ]);
      const seoResult =
        settled[0].status === 'fulfilled'
          ? settled[0].value
          : { data: undefined, error: { message: 'request failed' } };
      const aeoResult =
        settled[1].status === 'fulfilled'
          ? settled[1].value
          : { data: undefined, error: { message: 'request failed' } };
      const faqOk = settled[2].status === 'fulfilled' ? settled[2].value : false;

      if (seoResult.error || !seoResult.data) {
        failures.push(
          tSeo('failureSeo', { message: seoResult.error?.message || tSeo('genericFailed') })
        );
      } else {
        const s = seoResult.data.suggestion;
        // QA P2-2: same language guard as the store SEO page, Arabic never lands in an English field.
        setFormData(prev => applyAiSeoSuggestion(prev, s, mode).next);
      }

      if (aeoResult.error || !aeoResult.data) {
        failures.push(
          tSeo('failureAeo', { message: aeoResult.error?.message || tSeo('genericFailed') })
        );
      } else if (aeoAnswerIsEmpty(aeoResult.data.aeo)) {
        failures.push(tSeo('failureAeo', { message: tSeo('emptyAnswer') }));
      } else {
        const aeo = aeoResult.data.aeo;
        setFormData(prev => {
          const pair = applyAiLanguagePair(
            prev.metaDescriptionAeo,
            prev.metaDescriptionAeoAr,
            aeo.en,
            aeo.ar,
            mode
          );
          return { ...prev, metaDescriptionAeo: pair.en, metaDescriptionAeoAr: pair.ar };
        });
      }

      if (!faqOk) {
        failures.push(tSeo('failureFaqs'));
      }

      setSeoMessage(
        failures.length === 0
          ? tSeo('generateSuccessMessage')
          : tSeo('generatePartialFailureMessage', {
              failures: failures.join(locale === 'ar' ? '، ' : ', '),
            })
      );
    } catch {
      setSeoMessage(tSeo('networkError'));
    } finally {
      setSeoGenerating(false);
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product || saving) return;

    setError(null);
    setNameError(null);
    if (photosBusy) {
      setError(t('photosUploading'));
      reveal('media');
      return;
    }
    // A photo that failed to upload is not in the list: ask before saving without it.
    if (photosFailed > 0) {
      const ok = await askConfirm({
        object: t('photosFailedObject'),
        consequence: t('photosFailedConsequence', { count: photosFailed }),
        confirmLabel: t('photosFailedConfirm'),
      });
      if (!ok) {
        reveal('media');
        return;
      }
    }
    // A refused save names the problem AND opens the card it lives in (B7.4): a closed section never hides it.
    const refuse = (section: SectionId, message: string) => {
      setError(message);
      reveal(section);
    };
    // At least one name is required, in either language (NAME-PAIR-1); the empty side is the AI helper's to fill.
    if (!formData.name.trim() && !formData.nameAr.trim()) {
      const message = tFields('nameRequired');
      setNameError(message);
      refuse('basic', message);
      return;
    }
    // UX:PN-3 - gold-priced products never send a price; everything else needs at least 0.01.
    if (product.pricingMode !== 'gold_rate') {
      const priceNum = majorNumber(formData.price);
      if (!Number.isFinite(priceNum) || priceNum < 0.01) {
        setPriceError(tFields('priceMinError'));
        reveal('pricing');
        return;
      }
    }
    setPriceError(null);
    // Cost and discount: text that is not a number is refused, never read as "empty" (which would drop the cost or the
    // discount without a word). The quantity is checked below (parentStockField).
    const unreadable = [
      numberFieldProblem(formData.costPrice, 'money') ? tFields('costPrice') : null,
      discountType !== 'none' &&
      numberFieldProblem(discountValue, discountType === 'percentage' ? 'percent' : 'money')
        ? tFields('discountLabel')
        : null,
    ].filter(Boolean);
    if (unreadable.length > 0) {
      refuse('pricing', tFields('numberInvalid', { fields: unreadable.join(', ') }));
      return;
    }
    // Checked before the save starts, so a refusal never leaves the bar busy.
    const factsPayload = facts.filter(f => f.key || f.keyAr || f.value || f.valueAr);
    if (factsPayload.some(f => !(f.key || f.keyAr) || !(f.value || f.valueAr))) {
      refuse('facts', tFacts('needBoth'));
      return;
    }
    const leadRaw = formData.leadTimeDays.trim();
    const leadTimeDays = leadRaw === '' ? null : Number(leadRaw);
    if (
      leadTimeDays !== null &&
      (!Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > LEAD_TIME_MAX)
    ) {
      refuse('fulfilment', tFulfil('invalid', { max: LEAD_TIME_MAX }));
      return;
    }
    if (formData.slug.trim() !== '' && !isValidProductSlug(formData.slug)) {
      refuse('seo', tFields('slugInvalid'));
      return;
    }
    const personal = personalisationPayload(personalisation);
    if ('error' in personal) {
      refuse('personalisation', tPersonal(personal.error));
      return;
    }
    setSaving(true);

    try {
      const regularPriceFils = roundToMinor(majorNumber(formData.price));
      const costPriceInFils = formData.costPrice
        ? roundToMinor(majorNumber(formData.costPrice))
        : null;

      // Derive price + compareAtPrice from the discount input.
      const { finalPrice, finalCompareAtPrice, apiDiscountType, apiDiscountValue } =
        deriveDiscountedPrice(regularPriceFils, discountType, discountValue);

      // Sizes that cannot be saved (a missing price, a stock that is not a number) are refused BEFORE anything is written.
      const sizesProblem = sizesRef.current?.validate();
      if (sizesProblem) {
        setError(sizesProblem);
        reveal('sizes');
        setSaving(false);
        return;
      }
      // A product with sizes whose sizes did not load is not saved: its prices and stock would go unchecked, and the page
      // would say "saved".
      if (product.hasVariants && sizesRef.current?.status() !== 'ready') {
        setError(tSizes(sizesRef.current?.status() === 'failed' ? 'loadFailed' : 'notReady'));
        reveal('sizes');
        setSaving(false);
        return;
      }
      // Whether the product has sizes is read from the sizes as they are NOW (the card is ready here, or the product has none):
      // a flag loaded earlier goes stale when the last size is deleted.
      const hasSizes = !!sizesSummary;
      // Stock of a product WITHOUT sizes: sent only when the merchant changed it, with the number they saw.
      const stockField = parentStockField(hasSizes, formData.inventory, seenInventory);
      // Never say "saved" over a stock that was typed and is not going out.
      if (stockField.invalid) {
        refuse('inventory', tFields('quantityInvalid'));
        setSaving(false);
        return;
      }

      const body: Record<string, unknown> = {
        // An Arabic-only product sends only nameAr; an update without `name` never changes it (NAME-PAIR-1).
        ...(formData.name ? { name: formData.name } : {}),
        // Only a real change is sent; the API records the SlugRedirect from the old slug.
        ...slugForUpdate(formData.slug, product.slug),
        // Clearable free text (nameAr / description / descriptionAr / sku).
        // null clears, undefined leaves alone — same convention as metaTitle
        // below. These MUST send null: `undefined` omits the key, so an
        // emptied field saved with no effect and could never be cleared.
        ...productTextFields(formData, 'update'),
        ...barcodeField(formData.barcode, product.barcode, 'update'),
        excerpt: formData.excerpt || null,
        excerptAr: formData.excerptAr || null,
        // A gold-priced product's price, compare-at and discount belong to the repricer (Ruling B5-13).
        ...(product.pricingMode === 'gold_rate'
          ? {}
          : {
              price: finalPrice,
              // null clears an existing compare-at price when no discount is active.
              compareAtPrice: finalCompareAtPrice,
              // null clears previously stored discount columns.
              discountType: apiDiscountType,
              discountValue: apiDiscountValue,
            }),
        costPrice: costPriceInFils,
        // A product with sizes keeps its stock on the sizes (the quantity shown is their sum): never write the parent column.
        // Without sizes the stock is sent only when the merchant changed it, as a change against the number they saw.
        ...stockField.fields,
        // Only send when filled so an empty field doesn't clobber the existing
        // threshold with 0. The API leaves it untouched when omitted.
        ...(formData.lowStockThreshold !== ''
          ? { lowStockThreshold: parseInt(formData.lowStockThreshold, 10) }
          : {}),
        status: formData.status,
        isFeatured: formData.isFeatured,
        isNew: formData.isNew,
        isBestSeller: formData.isBestSeller,
        // null clears, undefined leaves alone — same convention as compareAtPrice.
        metaTitle: formData.metaTitle || null,
        metaTitleAr: formData.metaTitleAr || null,
        metaDescription: formData.metaDescription || null,
        metaDescriptionAr: formData.metaDescriptionAr || null,
        metaDescriptionAeo: formData.metaDescriptionAeo || null,
        metaDescriptionAeoAr: formData.metaDescriptionAeoAr || null,
        images: images.map((url, i) => ({ url, position: i })),
        facts: factsPayload,
        leadTimeDays,
        personalisation: personal.value,
        sizeChartId: formData.sizeChartId || null,
      };

      if (formData.category) {
        body.categories = [formData.category];
      } else {
        body.categories = [];
      }

      const { data: saved, error: apiError } = await apiPut<{ product?: { slug?: string } }>(
        `/api/v1/stores/${storeId}/products/${product.id}`,
        body
      );

      if (apiError) {
        // The stock moved (a sale) since the page opened: nothing was saved. The live number becomes the base, so the next
        // Save compares against it; the merchant's typed number stays in the field.
        const live = (apiError.details as { current?: unknown } | undefined)?.current;
        if (apiError.code === 'STOCK_CHANGED' && typeof live === 'number') {
          setSeenInventory(live);
          setError(
            tSizes('productStockChanged', {
              current: live,
              typed: stockField.fields.inventory ?? 0,
            })
          );
          reveal('inventory');
        } else {
          setError(apiError.message);
        }
        setSaving(false);
        return;
      }

      // The product is saved; the sizes follow (the product first: a refused product never touches a size).
      const sizesResult = await sizesRef.current?.save({ priceMinor: finalPrice });
      if (sizesResult && !sizesResult.ok) {
        setError(tSizes('productSavedSizesNot', { detail: sizesResult.message }));
        reveal('sizes');
        setSaving(false);
        return;
      }

      // Return to the products list after a successful edit so the merchant keeps working through the catalog.
      // `returnTo` (when present and same-store) restores the exact filtered list view. No router.refresh() and no
      // setSaving(false) on success: the bar stays busy until the route changes (UX:PN-1), and the list refetches
      // on mount.
      // A taken slug is saved with `-1` appended: say which link the product really got.
      const keptSlug = savedSlugIfChanged(body.slug as string | undefined, saved?.product?.slug);
      queueFlashToast(
        keptSlug ? t('toast.savedSlugChanged', { slug: keptSlug }) : t('toast.saved')
      );
      // a draft goes back to the Draft view: the Active list it came from would not show it
      router.push(returnToShowing(returnTo, formData.status));
    } catch {
      setError(t('updateFailed'));
      setSaving(false);
    }
  };

  const categoryOptions = [
    { value: '', label: tFields('noCategory') },
    ...categories.map(c => ({
      value: c.id,
      label: locale === 'ar' && c.nameAr ? c.nameAr : c.name,
    })),
  ];

  // Leaving without saving asks first when the form is dirty (the bar's «إلغاء»).
  const leavePage = async () => {
    if (dirty) {
      const ok = await askConfirm({
        object: t('leaveDialog.object'),
        consequence: t('leaveDialog.consequence'),
        confirmLabel: t('leaveDialog.confirmLabel'),
        tone: 'default',
      });
      if (!ok) return;
    }
    router.push(returnToShowing(returnTo, product?.status));
  };

  // One line per closed section card: what is inside, so the form can stay short (B7.4).
  const moneyLocale = locale === 'ar' ? 'ar' : 'en';
  const joinSummary = (parts: ReactNode[]): ReactNode => {
    const kept = parts.filter(Boolean);
    if (kept.length === 0) return undefined;
    return kept.map((part, i) => (
      <Fragment key={i}>
        {i > 0 ? ' · ' : null}
        {part}
      </Fragment>
    ));
  };
  const regularPrice = majorNumber(formData.price);
  const discountPct = (() => {
    if (discountType === 'none' || !discountValue || !Number.isFinite(regularPrice)) return null;
    const v =
      discountType === 'percentage' ? percentNumber(discountValue) : majorNumber(discountValue);
    if (!Number.isFinite(v) || v <= 0) return null;
    if (discountType === 'percentage') return v;
    return regularPrice > 0 ? (v / regularPrice) * 100 : null;
  })();
  const pricingSummary = joinSummary([
    product?.pricingMode === 'gold_rate' && product
      ? tSummary('price', { price: formatPrice(product.price, { locale: moneyLocale }) })
      : Number.isFinite(regularPrice) && regularPrice > 0
        ? tSummary('price', {
            price: formatPrice(roundToMinor(regularPrice), { locale: moneyLocale }),
          })
        : null,
    discountPct ? tSummary('discount', { pct: discountPct.toFixed(1).replace(/\.0$/, '') }) : null,
  ]);
  const inventorySummary = joinSummary([
    formData.sku
      ? tSummary.rich('sku', { sku: formData.sku, bdi: chunks => <bdi dir="ltr">{chunks}</bdi> })
      : null,
    formData.inventory !== ''
      ? tSummary('stock', { count: Number(formData.inventory) || 0 })
      : null,
  ]);
  const fulfilmentSummary =
    formData.leadTimeDays.trim() === ''
      ? tSummary('readyToShip')
      : tSummary('leadDays', { days: Number(formData.leadTimeDays) || 0 });
  const sizeGuideSummary = formData.sizeChartId
    ? (sizeCharts.find(c => c.id === formData.sizeChartId)?.name ?? tSummary('sizeFromCategory'))
    : tSummary('sizeFromCategory');
  const seoTitle =
    primaryLang === 'ar'
      ? formData.metaTitleAr || formData.metaTitle
      : formData.metaTitle || formData.metaTitleAr;
  const seoSummary = seoTitle || tSummary('seoEmpty');

  /** A collapsible section card (B7.4). A plain function, not a component, so its children keep their state. */
  const section = (id: SectionId, title: ReactNode, summary: ReactNode, body: ReactNode) => (
    <Disclosure
      variant="card"
      id={sectionDomId(id)}
      testId={`product-section-${id}`}
      title={title}
      summary={summary}
      open={sectionOpen[id]}
      onOpenChange={v => setSectionOpen(id, v)}
    >
      {body}
    </Disclosure>
  );
  /** The provenance chip / hand-back control for one AI-writable field (renders nothing when unowned). */
  const aiBadge = (field: string, resettable: boolean) => (
    <AiFieldBadge
      field={field}
      sources={aiSources}
      {...(resettable ? { storeId, productId: product?.id, onReset: handleAiReset } : {})}
    />
  );
  /** The bilingual group's one AI helper: translate into whichever side is empty (never overwrites). */
  const translateAssist = (
    key: string,
    kind: 'product-name' | 'free' | 'meta-title' | 'meta-description',
    enField: keyof typeof formData,
    arField: keyof typeof formData
  ) => (
    <AITranslateMissingButton
      compact
      storeId={storeId}
      label={tBf('translate')}
      pairs={[
        {
          key,
          en: String(formData[enField] ?? ''),
          ar: String(formData[arField] ?? ''),
          kind,
          onEnFilled: v => updateField(enField, v),
          onArFilled: v => updateField(arField, v),
        },
      ]}
    />
  );

  if (loading) {
    return (
      <AdminLayout title={t('loading')} subtitle="">
        <div className="flex items-center justify-center py-12">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
        </div>
      </AdminLayout>
    );
  }

  if (error && !product) {
    return (
      <AdminLayout title={notFound ? t('notFoundTitle') : t('loadFailedTitle')} subtitle="">
        <div className="rounded-md border bg-card p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted">
            <svg
              className="h-6 w-6 text-muted-foreground"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d={
                  notFound
                    ? 'M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'
                    : 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z'
                }
              />
            </svg>
          </div>
          <h3 className="mt-4 text-lg font-medium text-foreground">{error}</h3>
          {notFound && <p className="mt-2 text-sm text-muted-foreground">{t('notFoundBody')}</p>}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            {!notFound && <Button onClick={() => setReloadKey(k => k + 1)}>{t('retry')}</Button>}
            <Button
              variant={notFound ? 'default' : 'outline'}
              onClick={() => router.push(returnTo)}
            >
              {t('backToProducts')}
            </Button>
          </div>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout
      title={t('title', {
        name:
          (locale === 'ar' ? product?.nameAr || product?.name : product?.name || product?.nameAr) ||
          t('fallbackTitle'),
      })}
      subtitle={t('subtitle', { storeName: product?.store?.name || t('fallbackStore') })}
      actions={
        product ? (
          // Rule 2: the save lives in the sticky bar; the header holds one outline link + the "..." menu.
          <div className="flex flex-wrap items-center gap-2">
            <ViewInStoreLink
              storeHost={storeHost}
              slug={product.slug}
              status={product.status}
              label={t('viewInStore')}
            />
            <RowActions
              menuLabel={t('moreMenu')}
              items={[
                {
                  label: t('manageVariants'),
                  href: `/stores/${storeId}/products/${product.id}/variants`,
                },
                {
                  label: t('recommendations'),
                  href: `/stores/${storeId}/products/${product.id}/recommendations`,
                },
                {
                  label: t('deleteDialog.confirmLabel'),
                  destructive: true,
                  onSelect: () => void deleteProduct(),
                },
              ]}
            />
          </div>
        ) : undefined
      }
    >
      {product && (
        <div role="tablist" aria-label={tTabs('label')} className="mb-6 flex gap-2">
          {(['edit', 'overview'] as const).map(id => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={navItemClasses({ kind: 'tab', active: tab === id })}
            >
              {tTabs(id)}
            </button>
          ))}
        </div>
      )}
      {product && tab === 'overview' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <ProductInfoSections
              // The edit loader keeps the API's raw product, which carries the overview fields.
              product={product as unknown as Parameters<typeof ProductInfoSections>[0]['product']}
              statusBadge={statusBadge(product.status)}
              fallbackSku={tDetail('fallbackSku')}
            />
            <Product3dModelCard storeId={storeId} productId={product.id} />
          </div>
          <div className="space-y-6">
            <ProductSidebar
              product={product as unknown as Parameters<typeof ProductSidebar>[0]['product']}
            />
          </div>
        </div>
      )}
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        // Our own validation opens the card a problem is in; the browser's would stop on a control in a closed card.
        noValidate
        className={tab === 'overview' ? 'hidden' : 'pb-24'}
      >
        {justCreated && product && (
          <div
            role="status"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success-ink/30 bg-success/10 p-4 text-sm text-success-ink"
          >
            <span>{t('createdBanner')}</span>
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/stores/${storeId}/products/new`}
                className={buttonVariants({ variant: 'default', size: 'sm' })}
                data-testid="created-add-another"
              >
                {t('addAnother')}
              </Link>
              <Link
                href={`/stores/${storeId}/products/${product.id}/variants`}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t('addVariants')}
              </Link>
            </div>
          </div>
        )}
        {error && (
          <div className="mb-6 rounded-lg bg-destructive/10 p-4 text-sm text-destructive-ink">
            {error}
          </div>
        )}

        {/* The one column below `lg` is minmax(0,1fr): an automatic column grows to its widest child (a 377 px box on a
            360 px phone) and the whole page scrolled sideways. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-4">
            {section(
              'basic',
              tSections('basicInformation'),
              undefined,
              <div className="space-y-6">
                <BilingualField
                  label={tFields('nameGroup')}
                  primary={primaryLang}
                  error={nameError ?? undefined}
                  ar={{
                    value: formData.nameAr,
                    onChange: v => {
                      updateField('nameAr', v);
                      if (nameError) setNameError(null);
                    },
                    placeholder: primaryLang === 'ar' ? tFields('namePlaceholder') : undefined,
                    badge: aiBadge('nameAr', true),
                  }}
                  en={{
                    value: formData.name,
                    onChange: v => {
                      updateField('name', v);
                      if (nameError) setNameError(null);
                    },
                    placeholder: primaryLang === 'en' ? tFields('namePlaceholder') : undefined,
                    badge: aiBadge('name', true),
                  }}
                  assist={translateAssist('name', 'product-name', 'name', 'nameAr')}
                  testId="product-name-group"
                />
                <BilingualField
                  label={tFields('descriptionGroup')}
                  primary={primaryLang}
                  multiline
                  rows={4}
                  ar={{
                    value: formData.descriptionAr,
                    onChange: v => updateField('descriptionAr', v),
                    placeholder:
                      primaryLang === 'ar' ? tFields('descriptionPlaceholder') : undefined,
                    badge: aiBadge('descriptionAr', true),
                  }}
                  en={{
                    value: formData.description,
                    onChange: v => updateField('description', v),
                    placeholder:
                      primaryLang === 'en' ? tFields('descriptionPlaceholder') : undefined,
                    badge: aiBadge('description', true),
                  }}
                  assist={
                    <BalanceDescriptionButton
                      compact
                      storeId={storeId}
                      productId={product?.id}
                      onBalanced={handleBalanced}
                    />
                  }
                  testId="product-description-group"
                />
                <BilingualField
                  label={tFields('excerptGroup')}
                  primary={primaryLang}
                  multiline
                  rows={2}
                  ar={{
                    value: formData.excerptAr,
                    onChange: v => updateField('excerptAr', v),
                    placeholder: primaryLang === 'ar' ? tFields('excerptPlaceholder') : undefined,
                    // No storeId/productId on purpose: `excerpt` is written by the standalone bulk-ai-excerpt sweep,
                    // not the AI_AUTOFILL_FIELDS autopilot list, so the reset-field endpoint cannot regenerate it.
                    // Omitting the ids keeps the badge display-only.
                    badge: aiBadge('excerptAr', false),
                  }}
                  en={{
                    value: formData.excerpt,
                    onChange: v => updateField('excerpt', v),
                    placeholder: primaryLang === 'en' ? tFields('excerptPlaceholder') : undefined,
                    badge: aiBadge('excerpt', false),
                  }}
                  assist={translateAssist('excerpt', 'free', 'excerpt', 'excerptAr')}
                />
                <div>
                  <div className="mb-1 flex justify-end empty:hidden">
                    {/* searchTerms is an AI_AUTOFILL_FIELDS entry (search program P1): the autopilot fills empty
                        search words; editing them makes them yours. */}
                    {aiBadge('searchTerms', true)}
                  </div>
                  <SearchTermsField
                    namespace="products.edit.fields"
                    value={formData.searchTerms}
                    onChange={v => updateField('searchTerms', v)}
                  />
                </div>
              </div>
            )}

            {section(
              'media',
              tSections('media'),
              undefined,
              <>
                <p className="mb-4 text-sm text-muted-foreground">
                  {tFields('mediaSizeHint', productPhotoHintValues())}{' '}
                  {productPhotoGuidance(locale)}
                </p>
                <MultiImageUpload
                  values={images}
                  onChange={setImages}
                  onBusyChange={setPhotosBusy}
                  onFailedChange={setPhotosFailed}
                  disabled={saving}
                  folder="products"
                  storeId={storeId}
                  label={tFields('mediaHint')}
                  max={10}
                />
              </>
            )}

            {section(
              'pricing',
              tSections('pricing'),
              pricingSummary,
              <>
                {/* Row 1: Price (regular) + Cost */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Input
                    label={tFields('price')}
                    {...DECIMAL_INPUT}
                    step="0.01"
                    min={0.01}
                    value={formData.price}
                    onChange={e => {
                      updateField('price', e.target.value);
                      if (priceError) setPriceError(null);
                    }}
                    error={priceError ?? undefined}
                    placeholder={tFields('pricePlaceholder')}
                    required={product?.pricingMode !== 'gold_rate'}
                    disabled={product?.pricingMode === 'gold_rate'}
                  />
                  <Input
                    label={tFields('costPrice')}
                    {...DECIMAL_INPUT}
                    step="0.01"
                    min={0}
                    value={formData.costPrice}
                    onChange={e => updateField('costPrice', e.target.value)}
                    placeholder={tFields('pricePlaceholder')}
                  />
                </div>
                {/* Row 2: Discount dropdown + value input */}
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <Select
                    label={tFields('discountLabel')}
                    disabled={product?.pricingMode === 'gold_rate'}
                    value={discountType}
                    onChange={e => {
                      setDiscountType(e.target.value as DiscountTypeUI);
                      setDiscountValue('');
                    }}
                    options={[
                      { value: 'none', label: tFields('discountNone') },
                      { value: 'percentage', label: tFields('discountPercentage') },
                      { value: 'fixed', label: tFields('discountFixed') },
                    ]}
                  />
                  {discountType !== 'none' && (
                    <Input
                      label={
                        discountType === 'percentage'
                          ? tFields('discountPercentage')
                          : tFields('discountFixed')
                      }
                      {...DECIMAL_INPUT}
                      step={discountType === 'percentage' ? '0.01' : '0.01'}
                      min={0}
                      max={discountType === 'percentage' ? 100 : undefined}
                      value={discountValue}
                      onChange={e => setDiscountValue(e.target.value)}
                      placeholder={
                        discountType === 'percentage'
                          ? tFields('discountPercentagePlaceholder')
                          : tFields('discountValuePlaceholder')
                      }
                    />
                  )}
                </div>
                {/* Row 3: Preview cell */}
                {(() => {
                  if (discountType === 'none' || !discountValue || !formData.price) return null;
                  const regularFils = roundToMinor(majorNumber(formData.price));
                  if (!Number.isFinite(regularFils) || regularFils <= 0) return null;

                  let discountedFils = regularFils;
                  let pctOff = 0;

                  if (discountType === 'percentage') {
                    const pct = percentNumber(discountValue);
                    if (!Number.isFinite(pct) || pct <= 0) return null;
                    const basisPoints = Math.round(pct * 100);
                    const amount = computeDiscountAmount(regularFils, 'percentage', basisPoints);
                    discountedFils = regularFils - amount;
                    pctOff = pct;
                  } else {
                    const fixedFils = roundToMinor(majorNumber(discountValue));
                    if (!Number.isFinite(fixedFils) || fixedFils <= 0) return null;
                    const amount = computeDiscountAmount(regularFils, 'fixed', fixedFils);
                    discountedFils = regularFils - amount;
                    pctOff = (amount / regularFils) * 100;
                  }

                  if (discountedFils <= 0 || discountedFils >= regularFils) return null;

                  return (
                    <div className="mt-4 rounded-lg border border-border bg-muted/40 px-4 py-3">
                      <p className="text-xs text-muted-foreground mb-1">
                        {tFields('discountPreviewLabel')}
                      </p>
                      <p className="text-base font-semibold text-foreground">
                        {formatPrice(discountedFils)}{' '}
                        <span className="ms-2 text-sm font-normal line-through text-muted-foreground">
                          {formatPrice(regularFils)}
                        </span>{' '}
                        <span className="ms-1 text-sm font-medium text-success-ink">
                          {tFields('discountOff', { pct: pctOff.toFixed(1).replace(/\.0$/, '') })}
                        </span>
                      </p>
                    </div>
                  );
                })()}
                {/* Live profit hint — only renders when both price and cost are filled */}
                {(() => {
                  const sellPrice = majorNumber(formData.price);
                  const cost = majorNumber(formData.costPrice);
                  if (!Number.isFinite(sellPrice) || !Number.isFinite(cost) || sellPrice <= 0)
                    return null;
                  const margin = sellPrice - cost;
                  const marginPct = (margin / sellPrice) * 100;
                  const profitable = margin > 0;
                  return (
                    <p
                      className={`mt-3 text-sm ${profitable ? 'text-success-ink' : 'text-destructive-ink'}`}
                    >
                      {tFields('profitLabel')}{' '}
                      <span className="font-semibold">
                        {minorToDecimalString(roundToMinor(margin))} {REGION.currency} (
                        {marginPct.toFixed(1)}%)
                      </span>
                    </p>
                  );
                })()}
              </>
            )}

            <SizesAndOptionsCard
              ref={sizesRef}
              storeId={storeId}
              productId={productId}
              priceMajor={effectivePriceMajor}
              goldPriced={product?.pricingMode === 'gold_rate'}
              onDirtyChange={setSizesDirty}
              onSummary={setSizesSummary}
              wrap={(body, summary) => section('sizes', tSizes('title'), summary, body)}
            />

            {section(
              'inventory',
              tSections('inventory'),
              inventorySummary,
              <div className="grid gap-4 sm:grid-cols-3">
                <Input
                  label={tFields('sku')}
                  value={formData.sku}
                  onChange={e => updateField('sku', e.target.value)}
                  placeholder={tFields('skuPlaceholder')}
                />
                <div>
                  <Input
                    label={tFields('barcode')}
                    value={formData.barcode}
                    onChange={e => updateField('barcode', e.target.value)}
                    placeholder={tFields('barcodePlaceholder')}
                    dir="ltr"
                  />
                  <p className="mt-1 text-sm text-muted-foreground">{tFields('barcodeHint')}</p>
                </div>
                <Input
                  label={
                    sizesSummary
                      ? `${tFields('quantity')} (${tFields('quantityFromSizes')})`
                      : tFields('quantity')
                  }
                  {...WHOLE_INPUT}
                  value={sizesSummary ? String(sizesSummary.stock) : formData.inventory}
                  readOnly={!!sizesSummary}
                  onChange={e => updateField('inventory', e.target.value)}
                  placeholder={tFields('quantityPlaceholder')}
                />
                <Input
                  label={tFields('lowStockThreshold')}
                  type="number"
                  min={0}
                  value={formData.lowStockThreshold}
                  onChange={e => updateField('lowStockThreshold', e.target.value)}
                  placeholder={tFields('lowStockThresholdPlaceholder')}
                />
              </div>
            )}

            {section(
              'facts',
              tFacts('title'),
              tFacts('hint'),
              <FactsCard
                bare
                storeId={storeId}
                facts={facts}
                onChange={setFacts}
                template={storeTemplate}
                primaryLang={primaryLang}
              />
            )}

            {section(
              'personalisation',
              tPersonal('title'),
              tSummary(personalisation.enabled ? 'on' : 'off'),
              <PersonalisationCard bare value={personalisation} onChange={setPersonalisation} />
            )}

            {product
              ? section(
                  'gold',
                  tGold('title'),
                  tSummary(product.pricingMode === 'gold_rate' ? 'on' : 'off'),
                  <GoldPricingCard
                    bare
                    storeId={storeId}
                    product={product}
                    facts={facts}
                    onSaved={() => window.location.reload()}
                  />
                )
              : null}

            {product
              ? section(
                  'wholesale',
                  tWholesale('title'),
                  undefined,
                  <>
                    {taxError !== null && (
                      <ErrorState
                        compact
                        message={taxError}
                        onRetry={() => setTaxKey(k => k + 1)}
                      />
                    )}
                    <WholesalePricingCard
                      bare
                      storeId={storeId}
                      productId={product.id}
                      priceMinor={product.price}
                      costPriceMinor={product.costPrice ?? null}
                      moq={product.moq ?? null}
                      audience={product.audience ?? 'public'}
                      vatBasis={vatBasis}
                    />
                  </>
                )
              : null}

            {section(
              'fulfilment',
              tFulfil('title'),
              fulfilmentSummary,
              <FulfilmentCard
                bare
                part="lead"
                value={formData.leadTimeDays}
                onChange={v => updateField('leadTimeDays', v)}
                storeId={storeId}
                sizeCharts={sizeCharts}
                sizeChartId={formData.sizeChartId}
                onSizeChartChange={v => updateField('sizeChartId', v)}
              />
            )}

            {section(
              'sizeGuide',
              tSections('sizeGuide'),
              sizeGuideSummary,
              <FulfilmentCard
                bare
                part="size"
                value={formData.leadTimeDays}
                onChange={v => updateField('leadTimeDays', v)}
                storeId={storeId}
                sizeCharts={sizeCharts}
                sizeChartId={formData.sizeChartId}
                onSizeChartChange={v => updateField('sizeChartId', v)}
              />
            )}

            {/* SEO meta: what shows up on Google + social shares. "Generate with AI" fills SEO + AEO meta AND drafts
                FAQs in one action (the same endpoints the bulk sweeps use, so per-product regeneration stays
                consistent with the catalogue-wide flow). The product link (slug) lives here (B7.2). */}
            {section(
              'seo',
              tSections('seo'),
              seoSummary,
              <div className="space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="text-sm text-muted-foreground">{tSeo('hint')}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      onClick={() => generateAiContent('fill-empty')}
                      disabled={seoGenerating}
                      variant="outline"
                      size="sm"
                    >
                      <Sparkles aria-hidden="true" strokeWidth={1.75} className="h-4 w-4" />
                      {seoGenerating ? tSeo('generating') : tSeo('aiFillEmpty')}
                    </Button>
                    <Button
                      type="button"
                      onClick={() => generateAiContent('overwrite')}
                      disabled={seoGenerating}
                      variant="outline"
                      size="sm"
                    >
                      {tSeo('aiRegenerateAll')}
                    </Button>
                  </div>
                </div>
                {seoMessage && <p className="text-sm text-muted-foreground">{seoMessage}</p>}
                <SlugField value={formData.slug} onChange={v => updateField('slug', v)} />
                <BilingualField
                  label={tFields('metaTitleGroup')}
                  primary={primaryLang}
                  ar={{
                    value: formData.metaTitleAr,
                    onChange: v => updateField('metaTitleAr', v),
                    maxLength: 70,
                    badge: aiBadge('metaTitleAr', true),
                  }}
                  en={{
                    value: formData.metaTitle,
                    onChange: v => updateField('metaTitle', v),
                    maxLength: 70,
                    badge: aiBadge('metaTitle', true),
                  }}
                  assist={translateAssist('metaTitle', 'meta-title', 'metaTitle', 'metaTitleAr')}
                />
                <BilingualField
                  label={tFields('metaDescriptionGroup')}
                  primary={primaryLang}
                  multiline
                  rows={3}
                  ar={{
                    value: formData.metaDescriptionAr,
                    onChange: v => updateField('metaDescriptionAr', v),
                    maxLength: 180,
                    badge: aiBadge('metaDescriptionAr', true),
                  }}
                  en={{
                    value: formData.metaDescription,
                    onChange: v => updateField('metaDescription', v),
                    maxLength: 180,
                    badge: aiBadge('metaDescription', true),
                  }}
                  assist={translateAssist(
                    'metaDescription',
                    'meta-description',
                    'metaDescription',
                    'metaDescriptionAr'
                  )}
                />
                <div className="border-t border-border pt-4">
                  <p className="mb-3 text-sm text-muted-foreground">
                    {tSeo.rich('aeoExplanation', {
                      b: chunks => <span className="font-medium text-foreground">{chunks}</span>,
                    })}
                  </p>
                  <BilingualField
                    label={tFields('aeoGroup')}
                    primary={primaryLang}
                    multiline
                    rows={3}
                    ar={{
                      value: formData.metaDescriptionAeoAr,
                      onChange: v => updateField('metaDescriptionAeoAr', v),
                      maxLength: 180,
                    }}
                    en={{
                      value: formData.metaDescriptionAeo,
                      onChange: v => updateField('metaDescriptionAeo', v),
                      maxLength: 180,
                    }}
                    assist={translateAssist(
                      'metaDescriptionAeo',
                      'meta-description',
                      'metaDescriptionAeo',
                      'metaDescriptionAeoAr'
                    )}
                  />
                </div>
              </div>
            )}

            {/* FAQ editor, rendered after product loads. Uses the existing /products/:id/faqs CRUD endpoints + AI
                draft endpoint. */}
            {product && (
              <ProductFaqSection ref={faqSectionRef} storeId={storeId} productId={product.id} />
            )}

            {/* What an AI "replace existing" run overwrote on this product, with Undo (AITOOLS-4). */}
            {product && (
              <ReplaceHistory
                storeId={storeId}
                mode="product"
                productId={product.id}
                onRestored={() => window.location.reload()}
              />
            )}
          </div>

          <EditSidebar
            status={formData.status}
            onStatusChange={value => updateField('status', value)}
            statuses={statuses}
            category={formData.category}
            onCategoryChange={value => updateField('category', value)}
            categoryOptions={categoryOptions}
            isFeatured={formData.isFeatured}
            onFeaturedChange={value => updateField('isFeatured', value)}
            isNew={formData.isNew}
            onIsNewChange={value => updateField('isNew', value)}
            isBestSeller={formData.isBestSeller}
            onIsBestSellerChange={value => updateField('isBestSeller', value)}
            badgeLabel={formData.badgeLabel}
            onBadgeLabelChange={value => updateField('badgeLabel', value)}
            badgeLabelAr={formData.badgeLabelAr}
            onBadgeLabelArChange={value => updateField('badgeLabelAr', value)}
            primaryLang={primaryLang}
            storeId={storeId}
            productName={formData.name}
            productDescription={formData.description}
          />
        </div>
        <StickySaveBar
          persistent
          dirty={dirty}
          saving={saving}
          onReset={resetForm}
          onCancel={() => void leavePage()}
          cancelLabel={t('actions.cancel')}
          dirtyLabel={t('dirtyBar')}
          onSave={() => formRef.current?.requestSubmit()}
          saveLabel={t('actions.saveProduct')}
          error={error}
        />
      </form>
    </AdminLayout>
  );
}
