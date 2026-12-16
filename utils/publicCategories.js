const CompanyCategory = require("../models/companycategory.model");

// The public forms (/form) only offer these two Company
// Categories. Any other category is refused.
const PUBLIC_CATEGORY_NAMES = [
  /^\s*gen[\s-]*z\s+influencers?\s*$/i,
  /^\s*influencers?\s*(&|and)\s*content\s*creators?\s*$/i,
];

const findPublicCategories = async () => {
  const categories = await CompanyCategory.find({ isDeleted: { $ne: true } })
    .select("name")
    .lean();
  return PUBLIC_CATEGORY_NAMES.map((re) =>
    categories.find((c) => re.test(c.name || ""))
  ).filter(Boolean);
};

module.exports = { findPublicCategories };
