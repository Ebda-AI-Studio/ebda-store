import { assertActiveVariantPrice } from '../lib/sellable-price';
import { prisma, ambientScope } from '@ebda/database';
import { GoldRateService } from './gold-rate/gold-rate.service';
import { assertBarcodeAvailable, ensureBarcode, parseBarcodeOrThrow } from './barcode.service';
import { AppError } from '../middleware/error-handler';
import { invalidateStoreProductCaches } from '../lib/public-cache';
import { markProductEdited } from '../lib/mark-product-edited';
import logger from '../lib/logger';
import { deleteR2ObjectIfOrphan } from './r2-cleanup.service';
import { throwIfBundleFkViolation } from '../lib/bundle-fk-errors';
import { withSavepoint } from '../lib/savepoint';
import { storeMoney, storeStock, storeWriter } from '../lib/repo-factory';
import { notifyCatalogChanged } from '../lib/wa/catalog-state';
import { orderOptionValues, positionsForNewValue, positionsForOrder } from '@ebda/shared';

interface CreateOptionInput {
  name: string;
  nameAr?: string;
  values: Array<{
    value: string;
    valueAr?: string;
    swatchHex?: string | null;
    swatchImageUrl?: string | null;
  }>;
}

interface CreateVariantInput {
  sku?: string;
  barcode?: string;
  price?: number;
  compareAtPrice?: number;
  costPrice?: number;
  inventory?: number;
  weight?: number;
  // Optional + nullable: the admin form posts `null` to clear an existing
  // image (the create call doesn't really hit that branch since variants
  // are created from the generate-all flow, but Zod is parsed as
  // `nullable().optional()` so the type must accept null too).
  imageUrl?: string | null;
  optionValueIds: string[];
}

interface UpdateVariantInput {
  sku?: string | null;
  barcode?: string | null;
  price?: number | null;
  compareAtPrice?: number | null;
  costPrice?: number | null;
  inventory?: number;
  /**
   * The stock the merchant SAW when they edited `inventory`. With it the write is a change (inventory - expected) applied to
   * the stock as it is now, so a sale between load and save stays counted. Without it `inventory` is an absolute total.
   */
  expectedInventory?: number;
  weight?: number | null;
  imageUrl?: string | null;
  isActive?: boolean;
}

/** Most values one option can hold: creating an option, adding a value and the reorder route share it. */
const MAX_OPTION_VALUES = 50;

/** The stock moved (a sale) between the merchant's page load and the save, so the typed number can no longer apply. */
function stockChangedError(current?: number) {
  return new AppError(
    409,
    'STOCK_CHANGED',
    'The stock of this size changed since you opened the page. Check the number and enter it again.',
    current === undefined ? undefined : { current }
  );
}

export class VariantService {
  /**
   * Get product with options and variants
   */
  static async getProductVariants(storeId: string, productId: string) {
    const product = await (
      await storeWriter(storeId)
    ).product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: {
        options: {
          orderBy: { position: 'asc' },
          include: {
            values: {
              orderBy: { position: 'asc' },
            },
          },
        },
        variants: {
          orderBy: { position: 'asc' },
          include: {
            options: {
              include: {
                value: {
                  include: {
                    option: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    return {
      product: {
        id: product.id,
        name: product.name,
        nameAr: product.nameAr,
        // Parent SKU surfaced so the admin variant editor can auto-fill
        // a per-variant SKU as `<parentSku>-<variant identifier>` when
        // the merchant doesn't set one explicitly. Cuts down the number
        // of fields the merchant has to type per variant from 7 → 6.
        sku: product.sku,
        price: product.price,
        hasVariants: product.hasVariants,
        inventory: product.inventory,
      },
      // One order for every reader (shop, filters, dashboard): the merchant's own order, else natural for plain sizes.
      options: product.options.map(o => ({ ...o, values: orderOptionValues(o.values) })),
      variants: product.variants.map(v => ({
        ...v,
        optionValues: v.options.map(o => ({
          optionId: o.value.option.id,
          optionName: o.value.option.name,
          optionNameAr: o.value.option.nameAr,
          valueId: o.value.id,
          value: o.value.value,
          valueAr: o.value.valueAr,
        })),
      })),
    };
  }

  /**
   * Add option to a product
   */
  static async addOption(storeId: string, productId: string, input: CreateOptionInput) {
    const w = await storeWriter(storeId); // pg today; the store's Durable Object once its flag says 'do' (CF-WRITES-1)
    // Verify product exists
    const product = await w.product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: { options: true },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    // Check max options (typically 3)
    if (product.options.length >= 3) {
      throw new AppError(400, 'MAX_OPTIONS_REACHED', 'Products can have a maximum of 3 options');
    }

    // Check for duplicate option name
    const existingOption = await w.productOption.findFirst({
      where: { productId, name: input.name },
    });

    if (existingOption) {
      throw new AppError(400, 'DUPLICATE_OPTION', `Option "${input.name}" already exists`);
    }

    await markProductEdited(storeId, productId);

    // Create option with values
    const option = await w.productOption.create({
      data: {
        productId,
        name: input.name,
        nameAr: input.nameAr,
        position: product.options.length,
        values: {
          create: input.values.map((v, index) => ({
            value: v.value,
            valueAr: v.valueAr,
            swatchHex: v.swatchHex,
            swatchImageUrl: v.swatchImageUrl,
            position: index,
          })),
        },
      },
      include: {
        values: { orderBy: { position: 'asc' } },
      },
    });

    // Mark product as having variants if it's the first option
    if (!product.hasVariants) {
      await w.product.update({
        where: { id: productId, storeId },
        data: { hasVariants: true },
      });
    }

    // Public PDP/list payloads are cached and now carry option values.
    await invalidateStoreProductCaches(storeId);

    return option;
  }

  /**
   * Update option
   */
  static async updateOption(
    storeId: string,
    productId: string,
    optionId: string,
    input: { name?: string; nameAr?: string | null }
  ) {
    const w = await storeWriter(storeId);
    const option = await w.productOption.findFirst({
      where: {
        id: optionId,
        product: { id: productId, storeId, deletedAt: null },
      },
    });

    if (!option) {
      throw new AppError(404, 'NOT_FOUND', 'Option not found');
    }

    await markProductEdited(storeId, productId);
    return w.productOption.update({
      where: { id: optionId },
      data: {
        name: input.name,
        nameAr: input.nameAr,
      },
      include: {
        values: { orderBy: { position: 'asc' } },
      },
    });
  }

  /**
   * Delete option (and all associated variants)
   */
  static async deleteOption(storeId: string, productId: string, optionId: string) {
    const option = await (
      await storeWriter(storeId)
    ).productOption.findFirst({
      where: {
        id: optionId,
        product: { id: productId, storeId, deletedAt: null },
      },
      include: { product: { include: { options: true } } },
    });

    if (!option) {
      throw new AppError(404, 'NOT_FOUND', 'Option not found');
    }

    await markProductEdited(storeId, productId);

    // Capture imageUrls BEFORE the transaction deletes the rows so we
    // can clean up R2 after the commit. Variants are hard-deleted (no
    // soft-delete), so the image is genuinely orphaned once deleteMany
    // runs. We collect outside the tx so the select is a plain read
    // and doesn't enlarge the transaction window.
    const variantsToDelete = await (
      await storeWriter(storeId)
    ).productVariant.findMany({
      where: { productId },
      select: { imageUrl: true },
    });

    try {
      const w = await storeWriter(storeId);
      await w.$transaction([
        // Delete all variants since they depend on options
        w.productVariant.deleteMany({ where: { productId } }),
        // Delete option (cascade will delete values and variant option junctions)
        w.productOption.delete({ where: { id: optionId } }),
        // If no more options, mark product as not having variants
        ...(option.product.options.length <= 1
          ? [w.product.update({ where: { id: productId, storeId }, data: { hasVariants: false } })]
          : []),
      ]);
    } catch (err) {
      // Deleting an option takes ALL its variants with it in one deleteMany
      // — if any one of them is pinned by a bundle_items row, the whole
      // transaction rolls back (RESTRICT). This is inherently all-or-nothing
      // (an option's variants form one set), so the actionable error names
      // the option deletion as blocked rather than attempting a partial
      // per-variant retry.
      throwIfBundleFkViolation(err);
      throw err;
    }

    // Cached public payloads list this option's values (ids + swatches).
    await invalidateStoreProductCaches(storeId);

    // Fire-and-forget R2 cleanup after the commit — same pattern as
    // updateVariant / deleteVariant above.
    for (const v of variantsToDelete) {
      if (v.imageUrl) {
        void deleteR2ObjectIfOrphan(v.imageUrl).catch(err =>
          logger.warn({ err, productId, optionId }, '[variant.deleteOption] r2 cleanup failed')
        );
      }
    }
  }

  /**
   * Add value to an option
   */
  static async addOptionValue(
    storeId: string,
    productId: string,
    optionId: string,
    input: {
      value: string;
      valueAr?: string;
      swatchHex?: string | null;
      swatchImageUrl?: string | null;
    }
  ) {
    const option = await (
      await storeWriter(storeId)
    ).productOption.findFirst({
      where: {
        id: optionId,
        product: { id: productId, storeId, deletedAt: null },
      },
      include: { values: true },
    });

    if (!option) {
      throw new AppError(404, 'NOT_FOUND', 'Option not found');
    }

    // The same cap as the option's own creation (50): an option with more values could never be put in order.
    if (option.values.length >= MAX_OPTION_VALUES) {
      throw new AppError(
        400,
        'TOO_MANY_VALUES',
        `An option can have at most ${MAX_OPTION_VALUES} values`
      );
    }

    // Check for duplicate value
    const existingValue = option.values.find(v => v.value === input.value);
    if (existingValue) {
      throw new AppError(400, 'DUPLICATE_VALUE', `Value "${input.value}" already exists`);
    }

    await markProductEdited(storeId, productId);

    // A known size goes to its natural place; in a hand order the neighbours only shift to make room, they are never re-sorted.
    const plan = positionsForNewValue(option.values, input.value);
    const w = await storeWriter(storeId);
    // One batch: the neighbours that shift and the new value land together, never the shift without the value.
    const shifts = (plan.existing ?? []).flatMap(e => {
      const row = option.values.find(v => v.value === e.value);
      return row
        ? [w.productOptionValue.update({ where: { id: row.id }, data: { position: e.position } })]
        : [];
    });
    const create = w.productOptionValue.create({
      data: {
        optionId,
        value: input.value,
        valueAr: input.valueAr,
        swatchHex: input.swatchHex,
        swatchImageUrl: input.swatchImageUrl,
        position: plan.position,
      },
    });
    const results = await w.$transaction([...shifts, create] as never);
    const created = (results as unknown[])[shifts.length] as Awaited<typeof create>;
    await invalidateStoreProductCaches(storeId);
    return created;
  }

  /**
   * Update option value
   */
  static async updateOptionValue(
    storeId: string,
    productId: string,
    valueId: string,
    input: {
      value?: string;
      valueAr?: string | null;
      swatchHex?: string | null;
      swatchImageUrl?: string | null;
    }
  ) {
    const optionValue = await (
      await storeWriter(storeId)
    ).productOptionValue.findFirst({
      where: {
        id: valueId,
        option: {
          product: { id: productId, storeId, deletedAt: null },
        },
      },
    });

    if (!optionValue) {
      throw new AppError(404, 'NOT_FOUND', 'Option value not found');
    }

    await markProductEdited(storeId, productId);

    // One transaction: a value renamed while its variants keep the old title would never be retitled (the next save sees
    // no change).
    const db = await storeWriter(storeId);
    const next = {
      id: valueId,
      value: input.value ?? optionValue.value,
      valueAr: input.valueAr === undefined ? optionValue.valueAr : input.valueAr,
    };
    const retitles =
      next.value !== optionValue.value || next.valueAr !== optionValue.valueAr
        ? await VariantService.retitleWrites(storeId, productId, optionValue, next)
        : [];
    const [updated] = (await db.$transaction([
      db.productOptionValue.update({
        where: { id: valueId },
        data: {
          value: input.value,
          valueAr: input.valueAr,
          swatchHex: input.swatchHex,
          swatchImageUrl: input.swatchImageUrl,
        },
      }),
      ...retitles.map(data => db.productVariant.update(data)),
    ] as never)) as [{ id: string; value: string; valueAr: string | null }];
    await invalidateStoreProductCaches(storeId);
    return updated;
  }

  /**
   * A renamed option value renames the variants built from it. Only a title that is still the generated one (the values joined
   * in option order) follows; a title someone typed stays.
   */
  private static async retitleWrites(
    storeId: string,
    productId: string,
    before: { id: string; value: string; valueAr: string | null },
    after: { id: string; value: string; valueAr: string | null }
  ) {
    const db = await storeWriter(storeId);
    const options = await db.productOption.findMany({
      where: { productId },
      include: { values: true },
      orderBy: { position: 'asc' },
    });
    const variants = await db.productVariant.findMany({
      where: { productId, options: { some: { valueId: before.id } } },
      include: { options: true },
    });
    const writes: Array<{
      where: { id: string };
      data: { title?: string; titleAr?: string | null };
    }> = [];
    for (const variant of variants) {
      const chosen = new Set(variant.options.map(o => o.valueId));
      const stored = options.flatMap(o => o.values.filter(v => chosen.has(v.id)));
      const old = stored.map(v => (v.id === before.id ? before : v));
      const now = stored.map(v => (v.id === before.id ? after : v));
      const titleAr = (list: typeof old) =>
        list.every(v => v.valueAr) ? list.map(v => v.valueAr).join(' / ') : null;
      const data = {
        ...(variant.title === old.map(v => v.value).join(' / ')
          ? { title: now.map(v => v.value).join(' / ') }
          : {}),
        ...((variant.titleAr ?? null) === titleAr(old) ? { titleAr: titleAr(now) } : {}),
      };
      if (Object.keys(data).length > 0) writes.push({ where: { id: variant.id }, data });
    }
    return writes;
  }

  /**
   * Delete option value
   */
  static async deleteOptionValue(storeId: string, productId: string, valueId: string) {
    const optionValue = await (
      await storeWriter(storeId)
    ).productOptionValue.findFirst({
      where: {
        id: valueId,
        option: {
          product: { id: productId, storeId, deletedAt: null },
        },
      },
      include: { option: { include: { values: true } } },
    });

    if (!optionValue) {
      throw new AppError(404, 'NOT_FOUND', 'Option value not found');
    }

    // Prevent deleting last value
    if (optionValue.option.values.length <= 1) {
      throw new AppError(
        400,
        'LAST_VALUE',
        'Cannot delete the last value. Delete the option instead.'
      );
    }

    await markProductEdited(storeId, productId);

    // Delete any variants using this value.  Select imageUrl so we can
    // clean up R2 objects after the deletes commit.
    const variantsWithValue = await (
      await storeWriter(storeId)
    ).productVariant.findMany({
      where: {
        options: { some: { valueId } },
      },
      select: { id: true, imageUrl: true },
    });

    if (variantsWithValue.length > 0) {
      try {
        await (
          await storeWriter(storeId)
        ).productVariant.deleteMany({
          where: { id: { in: variantsWithValue.map(v => v.id) } },
        });
      } catch (err) {
        // Same all-or-nothing shape as deleteOption: every variant carrying
        // this option value is deleted together, so a single bundle-pinned
        // variant blocks the whole value deletion.
        throwIfBundleFkViolation(err);
        throw err;
      }
    }

    await (await storeWriter(storeId)).productOptionValue.delete({ where: { id: valueId } });
    await invalidateStoreProductCaches(storeId);

    // Fire-and-forget R2 cleanup for any variant images that were just
    // hard-deleted — same pattern as deleteVariant / deleteOption.
    for (const v of variantsWithValue) {
      if (v.imageUrl) {
        void deleteR2ObjectIfOrphan(v.imageUrl).catch(err =>
          logger.warn({ err, valueId }, '[variant.deleteOptionValue] r2 cleanup failed')
        );
      }
    }
  }

  /**
   * Create a new variant
   */
  static async createVariant(storeId: string, productId: string, input: CreateVariantInput) {
    const product = await (
      await storeWriter(storeId)
    ).product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: { options: { include: { values: true } } },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    // Validate option values
    const allValueIds = product.options.flatMap(o => o.values.map(v => v.id));
    for (const valueId of input.optionValueIds) {
      if (!allValueIds.includes(valueId)) {
        throw new AppError(400, 'INVALID_OPTION_VALUE', `Invalid option value ID: ${valueId}`);
      }
    }

    // Check if each option has exactly one value
    for (const option of product.options) {
      const matchingValues = input.optionValueIds.filter(id =>
        option.values.some(v => v.id === id)
      );
      if (matchingValues.length !== 1) {
        throw new AppError(400, 'INVALID_VARIANT', `Each option must have exactly one value`);
      }
    }

    // Check for duplicate variant
    const existingVariants = await (
      await storeWriter(storeId)
    ).productVariant.findMany({
      where: { productId },
      include: { options: true },
    });

    for (const existing of existingVariants) {
      const existingValueIds = existing.options.map(o => o.valueId).sort();
      const newValueIds = [...input.optionValueIds].sort();
      if (JSON.stringify(existingValueIds) === JSON.stringify(newValueIds)) {
        throw new AppError(400, 'DUPLICATE_VARIANT', 'This variant combination already exists');
      }
    }

    // Generate title from option values
    const optionValues = await (
      await storeWriter(storeId)
    ).productOptionValue.findMany({
      where: { id: { in: input.optionValueIds } },
      include: { option: true },
      orderBy: { option: { position: 'asc' } },
    });

    const title = optionValues.map(v => v.value).join(' / ');
    const titleAr = optionValues.every(v => v.valueAr)
      ? optionValues.map(v => v.valueAr).join(' / ')
      : null;

    // Ruling B5-13: a variant of a gold-rate product is priced by the repricer, never by the caller.
    const isGold = product.pricingMode === 'gold_rate';
    if (isGold && (input.price != null || input.compareAtPrice != null)) {
      throw new AppError(
        409,
        'GOLD_PRICE_MANAGED',
        "The price of a gold-rate product is calculated from the day's gold rate"
      );
    }

    // BARCODE-1: a typed/scanned barcode must be valid and unused anywhere in the store.
    const typedBarcode = input.barcode?.trim() ? parseBarcodeOrThrow(input.barcode) : undefined;
    if (typedBarcode) await assertBarcodeAvailable(storeId, typedBarcode);

    // QA-PRICE-ZERO-1: a new variant of an ACTIVE product is orderable at once, so its effective price (own override, else
    // the product's) must be above zero. A draft product may hold placeholders; a gold row is the repricer's.
    if (product.status === 'active') {
      assertActiveVariantPrice({
        price: input.price,
        productPrice: product.price,
        productPricingMode: product.pricingMode,
      });
    }

    // A Durable Object store refuses stock columns on a row write (Ruling CF-R7-4): the opening stock is set right after the
    // insert through the stock op, as ProductService.create does for a product. Gold rows go through goldCreateVariant.
    const openingStockOnDo = input.inventory && !isGold ? await storeStock(storeId) : null;

    // Create variant
    const createVariantRow = (db: Pick<typeof prisma, 'productVariant'>) =>
      db.productVariant.create({
        data: {
          productId,
          title,
          titleAr,
          sku: input.sku,
          barcode: typedBarcode,
          price: input.price,
          compareAtPrice: input.compareAtPrice,
          costPrice: input.costPrice,
          // 0 is the column default; a non-zero opening stock is a stock write (refused on a DO store until D2)
          ...(input.inventory && !openingStockOnDo ? { inventory: input.inventory } : {}),
          weight: input.weight,
          imageUrl: input.imageUrl,
          position: existingVariants.length,
          options: {
            create: input.optionValueIds.map(valueId => ({ valueId })),
          },
        },
        include: {
          options: {
            include: {
              value: {
                include: { option: true },
              },
            },
          },
        },
      });
    const variant = isGold
      ? await GoldRateService.asRepricer(
          storeId,
          productId,
          tx => createVariantRow(tx as unknown as Pick<typeof prisma, 'productVariant'>),
          // Durable Object store (Ruling CF-LAST-1): the insert and the re-price are one DO section, then the row is re-read
          async () => {
            const money = (await storeMoney(storeId))!;
            const { id } = await money.goldCreateVariant({
              productId,
              variant: {
                title,
                titleAr,
                sku: input.sku,
                barcode: typedBarcode,
                price: input.price,
                compareAtPrice: input.compareAtPrice,
                costPrice: input.costPrice,
                inventory: input.inventory,
                weight: input.weight,
                imageUrl: input.imageUrl,
                position: existingVariants.length,
              },
              optionValueIds: input.optionValueIds,
            });
            return (await storeWriter(storeId)).productVariant.findFirstOrThrow({
              where: { id },
              include: { options: { include: { value: { include: { option: true } } } } },
            }) as unknown as ReturnType<typeof createVariantRow>;
          }
        )
      : await createVariantRow(
          (await storeWriter(storeId)) as unknown as Pick<typeof prisma, 'productVariant'>
        );

    // INV-AUDIT-3: on a Postgres store the opening stock rode the insert; its movement row is written here (a DO store's op
    // and its gold-variant section write their own)
    if (input.inventory && !(await storeStock(storeId)))
      await prisma.inventoryHistory.create({
        data: {
          productId,
          storeId,
          type: 'initial',
          quantity: input.inventory,
          previousStock: 0,
          newStock: input.inventory,
          reason: 'Opening stock',
          reference: variant.id,
          createdBy: ambientScope().userId ?? null,
        },
      });

    if (openingStockOnDo && input.inventory) {
      try {
        const r = await openingStockOnDo.setVariantInventory({
          productId,
          updates: [{ variantId: variant.id, inventory: input.inventory }],
          type: 'initial',
          reason: 'Opening stock',
        });
        if (r.updated !== 1)
          throw new AppError(500, 'STOCK_WRITE_FAILED', 'Variant stock was not set');
        (variant as { inventory: number }).inventory = input.inventory;
      } catch (err) {
        // Compensate: a variant that was asked to have stock must not exist with 0 (the merchant would sell nothing).
        await (await storeWriter(storeId)).productVariant
          .delete({ where: { id: variant.id } })
          .catch(() => undefined);
        throw err;
      }
    }

    // BARCODE-1: no barcode typed -> the store's next in-store EAN-13 (when inventory.barcode is on).
    const autoBarcode = typedBarcode
      ? null
      : await ensureBarcode(storeId, { variantId: variant.id });

    const result = {
      ...variant,
      barcode: autoBarcode ?? variant.barcode,
      optionValues: variant.options.map(o => ({
        optionId: o.value.option.id,
        optionName: o.value.option.name,
        optionNameAr: o.value.option.nameAr,
        valueId: o.value.id,
        value: o.value.value,
        valueAr: o.value.valueAr,
      })),
    };

    // Variant stock/price is serialised into the storefront product list,
    // detail and suggest caches (lib/public-cache.ts, which states that ANY
    // write changing price or stock MUST bust them). Without this the
    // merchant restocks a variant and the storefront keeps serving "Sold
    // Out" until the TTL lapses.
    await invalidateStoreProductCaches(storeId);

    return result;
  }

  /**
   * Update a variant
   */
  static async updateVariant(
    storeId: string,
    productId: string,
    variantId: string,
    input: UpdateVariantInput
  ) {
    const variant = await (
      await storeWriter(storeId)
    ).productVariant.findFirst({
      where: {
        id: variantId,
        product: { id: productId, storeId, deletedAt: null },
      },
      include: { product: { select: { status: true, price: true, pricingMode: true } } },
    });

    if (!variant) {
      throw new AppError(404, 'NOT_FOUND', 'Variant not found');
    }

    // QA-PRICE-ZERO-1: the variant as it will be after this update must not be orderable for free on an active product.
    if (variant.product.status === 'active') {
      assertActiveVariantPrice({
        isActive: input.isActive ?? variant.isActive,
        price: input.price !== undefined ? input.price : variant.price,
        productPrice: variant.product.price,
        productPricingMode: variant.product.pricingMode,
        variantPricingMode: variant.pricingMode,
      });
    }

    // BARCODE-1: validate a changed barcode; '' clears it.
    let barcodeUpdate: { barcode?: string | null } = {};
    if (input.barcode !== undefined) {
      const raw = input.barcode?.trim();
      if (!raw) barcodeUpdate = { barcode: null };
      else {
        const value = parseBarcodeOrThrow(raw);
        await assertBarcodeAvailable(storeId, value, { variantId });
        barcodeUpdate = { barcode: value };
      }
    }

    await markProductEdited(storeId, productId);

    // A Durable Object store refuses stock columns on a row write (Ruling CF-R7-4): a changed stock goes through the stock op.
    const { inventory: newInventory, expectedInventory, ...rowInput } = input;
    // A checked change: `inventory` is written ONLY if the live stock is still the number the merchant saw (`expectedInventory`).
    // If the stock already is the typed number the same save arrived twice: success, no second write, no second history row.
    // Anything else is a change in between (a sale): 409 STOCK_CHANGED with the live number, nothing written.
    const checked =
      newInventory !== undefined &&
      expectedInventory !== undefined &&
      newInventory !== expectedInventory;
    const typedUnchanged =
      newInventory !== undefined && expectedInventory !== undefined && !checked;
    // A store on its Durable Object (the Worker has no Postgres): stock and the is-active toggle move through DO stock ops.
    const doStock = await storeStock(storeId);
    const stockOnDo = newInventory !== undefined ? doStock : null;
    if (stockOnDo && newInventory !== undefined && !typedUnchanged) {
      const r = await stockOnDo.setVariantInventory({
        productId,
        updates: [
          {
            variantId,
            inventory: newInventory,
            ...(expectedInventory !== undefined ? { expected: expectedInventory } : {}),
          },
        ],
      });
      if (r.updated !== 1) {
        const row = r.results?.[0];
        if (row?.reason === 'STOCK_CHANGED') throw stockChangedError(row.current);
        throw new AppError(404, 'NOT_FOUND', 'Variant not found');
      }
    }
    // Postgres: compare and write are one conditional update (inventory = the seen number); no row changed = look again.
    let pgInventory: number | undefined;
    let pgStockMove: { previous: number; next: number } | null = null;
    if (!stockOnDo && newInventory !== undefined) {
      if (expectedInventory === undefined) {
        pgInventory = newInventory;
        if (variant.inventory !== newInventory)
          pgStockMove = { previous: variant.inventory, next: newInventory };
      } else if (checked) {
        const w = await storeWriter(storeId);
        const { count } = await w.productVariant.updateMany({
          where: { id: variantId, productId, product: { storeId }, inventory: expectedInventory },
          data: { inventory: newInventory },
        });
        if (count > 0) {
          pgStockMove = { previous: expectedInventory, next: newInventory };
        } else {
          const live = await w.productVariant.findFirst({
            where: { id: variantId, productId, product: { storeId } },
            select: { inventory: true },
          });
          if (!live) throw new AppError(404, 'NOT_FOUND', 'Variant not found');
          if (live.inventory !== newInventory) throw stockChangedError(live.inventory);
        }
      }
    }
    // On a DO store an is-active CHANGE goes through `setVariantActive` below (the row and its stock-history entry in one DO
    // transaction), so the row update leaves `isActive` out.
    const toggleOnDo =
      doStock && input.isActive !== undefined && input.isActive !== variant.isActive;
    const rowData: Record<string, unknown> = {
      ...(stockOnDo || expectedInventory !== undefined
        ? rowInput
        : { ...rowInput, inventory: newInventory }),
      ...barcodeUpdate,
    };
    if (pgInventory !== undefined) rowData.inventory = pgInventory;
    if (rowData.inventory === undefined) delete rowData.inventory;
    if (toggleOnDo) delete rowData.isActive;
    const updated = await (
      await storeWriter(storeId)
    ).productVariant.update({
      where: { id: variantId },
      data: rowData,
      include: {
        options: {
          include: {
            value: {
              include: { option: true },
            },
          },
        },
      },
    });

    // INV-AUDIT-3: every stock change is a movement row (the Durable Object op writes its own).
    const pgHistory: Array<{
      quantity: number;
      previousStock: number;
      newStock: number;
      reason: string;
      reference: string;
      createdBy: string | null;
    }> = [];
    if (pgStockMove) {
      pgHistory.push({
        quantity: pgStockMove.next - pgStockMove.previous,
        previousStock: pgStockMove.previous,
        newStock: pgStockMove.next,
        reason: 'Variant stock update',
        reference: variantId,
        createdBy: ambientScope().userId ?? null,
      });
    }

    // Disabling (or re-enabling) a variant that HOLDS stock moves those units
    // out of (or back into) every stock and stock-value figure (a disabled
    // variant is not stock — inventory-model.md, Ruling M5-6), without any
    // quantity changing. Record it in the stock history so the drop is
    // traceable (issue 2146): quantity 0, previous = new = the variant's
    // units, so no reader that sums movements is affected.
    if (toggleOnDo) {
      await doStock.setVariantActive({ productId, variantId, isActive: input.isActive! });
      updated.isActive = input.isActive!;
    } else if (
      input.isActive !== undefined &&
      input.isActive !== variant.isActive &&
      variant.inventory !== 0
    ) {
      pgHistory.push({
        quantity: 0,
        previousStock: variant.inventory,
        newStock: variant.inventory,
        reason: input.isActive
          ? `Variant re-enabled — ${variant.inventory} unit(s) count as stock again`
          : `Variant disabled — ${variant.inventory} unit(s) no longer count as stock`,
        reference: `variant:${variantId}`,
        createdBy: null,
      });
    }

    for (const h of pgHistory) {
      await prisma.inventoryHistory.create({
        data: { productId, storeId, type: 'adjustment', ...h },
      });
    }

    // If the variant's image URL changed, queue the old object for R2
    // cleanup. Skip when input.imageUrl is undefined (caller didn't
    // touch the field) — only the explicit-set or explicit-null cases
    // should trigger a delete.
    if (input.imageUrl !== undefined && variant.imageUrl && variant.imageUrl !== input.imageUrl) {
      void deleteR2ObjectIfOrphan(variant.imageUrl).catch(err =>
        logger.warn({ err, variantId }, '[variant.update] r2 cleanup failed')
      );
    }

    // Variant stock/price is serialised into the storefront product list,
    // detail and suggest caches (lib/public-cache.ts, which states that ANY
    // write changing price or stock MUST bust them). Without this the
    // merchant restocks a variant and the storefront keeps serving "Sold
    // Out" until the TTL lapses.
    await invalidateStoreProductCaches(storeId);

    return updated;
  }

  /**
   * Delete a variant
   */
  static async deleteVariant(storeId: string, productId: string, variantId: string) {
    const variant = await (
      await storeWriter(storeId)
    ).productVariant.findFirst({
      where: {
        id: variantId,
        product: { id: productId, storeId, deletedAt: null },
      },
    });

    if (!variant) {
      throw new AppError(404, 'NOT_FOUND', 'Variant not found');
    }

    await markProductEdited(storeId, productId);
    try {
      await (await storeWriter(storeId)).productVariant.delete({ where: { id: variantId } });
    } catch (err) {
      throwIfBundleFkViolation(err);
      throw err;
    }

    // Variant rows are hard-deleted (no soft-delete on this table), so
    // the image is genuinely orphaned the moment the row goes. Safe to
    // clean up immediately.
    if (variant.imageUrl) {
      void deleteR2ObjectIfOrphan(variant.imageUrl).catch(err =>
        logger.warn({ err, variantId }, '[variant.delete] r2 cleanup failed')
      );
    }

    // Variant stock/price is serialised into the storefront product list,
    // detail and suggest caches (lib/public-cache.ts, which states that ANY
    // write changing price or stock MUST bust them). Without this the
    // merchant restocks a variant and the storefront keeps serving "Sold
    // Out" until the TTL lapses.
    await invalidateStoreProductCaches(storeId);
  }

  /**
   * Generate all possible variants from current options
   */
  static async generateVariants(storeId: string, productId: string) {
    const product = await (
      await storeWriter(storeId)
    ).product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: {
        options: {
          orderBy: { position: 'asc' },
          include: {
            values: { orderBy: { position: 'asc' } },
          },
        },
        variants: { include: { options: true } },
      },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    if (product.options.length === 0) {
      throw new AppError(400, 'NO_OPTIONS', 'Product has no options defined');
    }

    // Generate all combinations
    const combinations = this.generateCombinations(product.options.map(o => o.values));

    // Filter out existing variants
    const existingCombinations = new Set(
      product.variants.map(v =>
        v.options
          .map(o => o.valueId)
          .sort()
          .join(',')
      )
    );

    const newCombinations = combinations.filter(
      combo =>
        !existingCombinations.has(
          combo
            .map(v => v.id)
            .sort()
            .join(',')
        )
    );

    // Create new variants
    const created: string[] = [];
    for (const combo of newCombinations) {
      const title = combo.map(v => v.value).join(' / ');
      const titleAr = combo.every(v => v.valueAr) ? combo.map(v => v.valueAr).join(' / ') : null;

      const createRow = (db: Pick<typeof prisma, 'productVariant'>) =>
        db.productVariant.create({
          data: {
            productId,
            title,
            titleAr,
            position: product.variants.length + created.length,
            options: {
              create: combo.map(value => ({ valueId: value.id })),
            },
          },
        });
      // Ruling B5-13: a generated variant of a gold-rate product is born priced by the repricer.
      const variant =
        product.pricingMode === 'gold_rate'
          ? await GoldRateService.asRepricer(
              storeId,
              productId,
              tx => createRow(tx as unknown as Pick<typeof prisma, 'productVariant'>),
              async () =>
                (await storeMoney(storeId))!.goldCreateVariant({
                  productId,
                  variant: { title, titleAr, position: product.variants.length + created.length },
                  optionValueIds: combo.map(value => value.id),
                }) as never
            )
          : await createRow(
              (await storeWriter(storeId)) as unknown as Pick<typeof prisma, 'productVariant'>
            );

      created.push(variant.id);
      await ensureBarcode(storeId, { variantId: variant.id });
    }

    // Variant stock/price is serialised into the storefront product list,
    // detail and suggest caches (lib/public-cache.ts, which states that ANY
    // write changing price or stock MUST bust them). Without this the
    // merchant restocks a variant and the storefront keeps serving "Sold
    // Out" until the TTL lapses.
    await invalidateStoreProductCaches(storeId);

    return {
      created: created.length,
      existing: product.variants.length,
      total: product.variants.length + created.length,
    };
  }

  /**
   * Bulk update variant inventory
   */
  static async bulkUpdateInventory(
    storeId: string,
    productId: string,
    updates: Array<{ variantId: string; inventory: number }>
  ) {
    const stock = await storeStock(storeId);
    if (stock) {
      // Durable Object path (Ruling CF-STOCK-1): one section, an unknown variant fails alone.
      const r = await stock.setVariantInventory({ productId, updates });
      await notifyCatalogChanged({ storeId, productIds: [productId] });
      await invalidateStoreProductCaches(storeId);
      return { updated: r.updated, failed: r.failed };
    }

    const product = await prisma.product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    // One at a time, each in its own savepoint (issue 2215's class). The
    // route runs in the request's single tenant transaction: a failing item
    // used to abort it while the catch reported "success: false" for that
    // item and success for the rest — and the COMMIT then silently rolled
    // every item back. Savepoints on one connection cannot interleave, so the
    // items are not run concurrently.
    const results: Array<{ variantId: string; success: boolean }> = [];
    for (const update of updates) {
      try {
        const updated = await withSavepoint(async () => {
          const variant = await prisma.productVariant.findFirst({
            where: { id: update.variantId, productId },
          });
          if (!variant) return false;
          await prisma.productVariant.update({
            where: { id: update.variantId },
            data: { inventory: update.inventory },
          });
          // INV-AUDIT-3: every stock change is a movement row (the DO op writes the same one)
          if (variant.inventory !== update.inventory)
            await prisma.inventoryHistory.create({
              data: {
                productId,
                storeId,
                type: 'adjustment',
                quantity: update.inventory - variant.inventory,
                previousStock: variant.inventory,
                newStock: update.inventory,
                reason: 'Variant stock update',
                reference: update.variantId,
                createdBy: ambientScope().userId ?? null,
              },
            });
          return true;
        });
        results.push({ variantId: update.variantId, success: updated });
      } catch {
        results.push({ variantId: update.variantId, success: false });
      }
    }

    // Variant stock is serialised into the storefront product list, detail
    // and suggest caches (lib/public-cache.ts, which states that ANY write
    // changing price or stock MUST bust them). This is the bulk restock path
    // — the one a merchant reaches for first — so a stale cache here reads
    // exactly like the restock never happened.
    await invalidateStoreProductCaches(storeId);

    return {
      updated: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
    };
  }

  /**
   * Store the merchant's order of the values of one option. `valueIds` must be exactly the values of the option; the order is
   * kept as a hand order (positions at OPTION_VALUE_HAND_BASE and above, see @ebda/shared option-order).
   */
  static async reorderOptionValues(
    storeId: string,
    productId: string,
    optionId: string,
    valueIds: string[]
  ) {
    const w = await storeWriter(storeId);
    const option = await w.productOption.findFirst({
      where: { id: optionId, product: { id: productId, storeId, deletedAt: null } },
      include: { values: true },
    });
    if (!option) throw new AppError(404, 'NOT_FOUND', 'Option not found');
    const have = new Set(option.values.map(v => v.id));
    if (
      valueIds.length !== have.size ||
      new Set(valueIds).size !== valueIds.length ||
      !valueIds.every(id => have.has(id))
    ) {
      throw new AppError(
        400,
        'INVALID_VALUE_ORDER',
        'The order must name every value of this option exactly once'
      );
    }
    await markProductEdited(storeId, productId);

    // One batch: a failure in the middle never leaves a mix of hand and natural positions.
    await w.$transaction(
      positionsForOrder(valueIds).map(p =>
        w.productOptionValue.update({ where: { id: p.id }, data: { position: p.position } })
      ) as never
    );
    await invalidateStoreProductCaches(storeId);
  }

  /**
   * Reorder options
   */
  static async reorderOptions(storeId: string, productId: string, optionIds: string[]) {
    const product = await (
      await storeWriter(storeId)
    ).product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: { options: true },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    // Validate all option IDs belong to this product
    const validOptionIds = new Set(product.options.map(o => o.id));
    for (const optionId of optionIds) {
      if (!validOptionIds.has(optionId)) {
        throw new AppError(
          400,
          'INVALID_OPTION',
          `Option ${optionId} does not belong to this product`
        );
      }
    }

    await markProductEdited(storeId, productId);
    const w = await storeWriter(storeId);
    await w.$transaction(
      optionIds.map((optionId, index) =>
        w.productOption.update({
          where: { id: optionId },
          data: { position: index },
        })
      )
    );
  }

  /**
   * Reorder variants
   */
  static async reorderVariants(storeId: string, productId: string, variantIds: string[]) {
    const product = await (
      await storeWriter(storeId)
    ).product.findFirst({
      where: { id: productId, storeId, deletedAt: null },
      include: { variants: true },
    });

    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    // Validate all variant IDs belong to this product
    const validVariantIds = new Set(product.variants.map(v => v.id));
    for (const variantId of variantIds) {
      if (!validVariantIds.has(variantId)) {
        throw new AppError(
          400,
          'INVALID_VARIANT',
          `Variant ${variantId} does not belong to this product`
        );
      }
    }

    const w = await storeWriter(storeId);
    await w.$transaction(
      variantIds.map((variantId, index) =>
        w.productVariant.update({
          where: { id: variantId },
          data: { position: index },
        })
      )
    );

    // Deliberately NOT busting the product caches (unlike every other mutator
    // in this service): this writes `position` only, and no cached storefront
    // payload orders on variant position — the PDP renders variants in the
    // order the detail query returns them, which this does not feed. If a
    // cached surface ever starts honouring variant order, add the bust here.
  }

  // Helper to generate all combinations
  private static generateCombinations<T>(arrays: T[][]): T[][] {
    if (arrays.length === 0) return [[]];
    if (arrays.length === 1) return arrays[0].map(item => [item]);

    const result: T[][] = [];
    const restCombinations = this.generateCombinations(arrays.slice(1));

    for (const item of arrays[0]) {
      for (const rest of restCombinations) {
        result.push([item, ...rest]);
      }
    }

    return result;
  }
}
