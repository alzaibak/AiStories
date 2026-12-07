/**
 * Un avis par lecteur et par contenu (histoire ou livre).
 *
 * La règle était portée par la seule transaction applicative : deux inserts
 * simultanés pouvaient encore passer quand aucune ligne n'existait. Les index
 * uniques la rendent structurelle. Les doublons hérités sont ramenés à l'avis
 * le plus ancien avant la création des index.
 */
module.exports = {
  async up({ queryInterface, Sequelize }) {
    for (const column of ['storyId', 'bookId']) {
      const suffix = column === 'storyId' ? 'story_user' : 'book_user';
      const name = `story_reviews_${suffix}_unique`;

      const duplicates = await queryInterface.sequelize.query(
        `SELECT id FROM story_reviews
         WHERE ${column} IS NOT NULL
           AND id NOT IN (
             SELECT keepId FROM (
               SELECT MIN(id) AS keepId FROM story_reviews
               WHERE ${column} IS NOT NULL
               GROUP BY ${column}, userId
             ) AS kept
           )`,
        { type: Sequelize.QueryTypes.SELECT }
      );
      if (duplicates.length) {
        console.warn(
          `[061] ${duplicates.length} avis en double supprimé(s) pour ${column} ` +
          '(l’avis le plus ancien est conservé).'
        );
        await queryInterface.bulkDelete('story_reviews', {
          id: duplicates.map((row) => row.id)
        });
      }

      const indexes = await queryInterface.showIndex('story_reviews');
      if (!indexes.some((index) => index.name === name)) {
        await queryInterface.addIndex('story_reviews', [column, 'userId'], {
          name,
          unique: true
        });
      }
    }
  },

  async down({ queryInterface }) {
    for (const [column, suffix] of [['storyId', 'story_user'], ['bookId', 'book_user']]) {
      const name = `story_reviews_${suffix}_unique`;
      const indexes = await queryInterface.showIndex('story_reviews');
      if (!indexes.some((index) => index.name === name)) continue;
      // Si l'index unique sert aussi d'index de clé étrangère (schéma créé par
      // `sync`), MySQL refuse de le retirer : on installe d'abord un index simple.
      const covered = indexes.some((index) =>
        index.name !== name &&
        Array.isArray(index.fields) &&
        index.fields[0] &&
        index.fields[0].attribute === column
      );
      if (!covered) {
        await queryInterface.addIndex('story_reviews', [column], {
          name: `story_reviews_${column}_fk`
        });
      }
      await queryInterface.removeIndex('story_reviews', name);
    }
  }
};
