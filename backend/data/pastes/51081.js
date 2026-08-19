function getRecipe(name) {
  const recipes = loadRecipes();
  return recipes.find(r => r.name === name);
}
