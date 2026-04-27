import mysql from 'mysql2/promise';
import axios from 'axios';
import * as cheerio from 'cheerio';

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  port: parseInt(process.env.MYSQL_PORT),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});

async function initDatabase() {
  const conn = await pool.getConnection();
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS shops (
        id INT AUTO_INCREMENT PRIMARY KEY,
        naam VARCHAR(255) NOT NULL,
        adres VARCHAR(255),
        opening_hours TEXT,
        website VARCHAR(255),
        categorie VARCHAR(100),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        shop_id INT NOT NULL,
        naam VARCHAR(255) NOT NULL,
        beschrijving TEXT,
        prijs DECIMAL(10, 2),
        image_url VARCHAR(500),
        buy_url VARCHAR(500),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS venues (
        id INT AUTO_INCREMENT PRIMARY KEY,
        naam VARCHAR(255) NOT NULL,
        adres VARCHAR(255),
        type VARCHAR(100),
        opening_hours TEXT,
        website VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        venue_id INT,
        naam VARCHAR(255) NOT NULL,
        beschrijving TEXT,
        datum DATE,
        prijs DECIMAL(10, 2),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE
      )
    `);

    console.log('Database tables initialized');
  } catch (error) {
    console.error('Database initialization error:', error.message);
  } finally {
    conn.release();
  }
}

async function fetchWithRetry(url, maxRetries = 3) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const response = await axios.get(url, {
        timeout: 10000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      return response.data;
    } catch (error) {
      console.error(`Fetch error for ${url} (attempt ${i + 1}/${maxRetries}):`, error.message);
      if (i === maxRetries - 1) return null;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

async function scrapeGoudengidsShops() {
  console.log('Scraping Goudengids for Enschede shops...');
  const shops = [];

  try {
    const searchUrl = 'https://www.goudengids.nl/zoeken?q=enschede&type=bedrijf';
    const html = await fetchWithRetry(searchUrl);

    if (!html) {
      console.error('Failed to fetch Goudengids shops');
      return shops;
    }

    const $ = cheerio.load(html);
    const shopElements = $('.search-result, .business-listing, [data-business]');

    console.log(`Found ${shopElements.length} potential shops`);

    for (const element of shopElements) {
      try {
        const $shop = $(element);

        const naam = $shop.find('.business-name, h2, .title').first().text().trim();
        const adres = $shop.find('.address, .location, [data-address]').first().text().trim();
        const website = $shop.find('a[href*="http"]').attr('href');
        const openingHours = $shop.find('.opening-hours, .hours, [data-hours]').text().trim();

        if (!naam || !adres || !openingHours) {
          console.log(`Skipping ${naam || 'unknown'} - missing required fields`);
          continue;
        }

        const isWebshop = /webshop|online|e-commerce|internet/i.test(naam + ' ' + adres);
        if (isWebshop) {
          console.log(`Skipping ${naam} - appears to be webshop`);
          continue;
        }

        const shopUrl = $shop.find('a').attr('href');
        const categorie = $shop.find('.category, .type, [data-category]').text().trim() || 'Overig';

        console.log(`Found shop: ${naam} at ${adres}`);

        const producten = await scrapeShopProducts(shopUrl, naam);

        shops.push({
          naam,
          adres,
          opening_hours: openingHours,
          website: website || shopUrl,
          categorie,
          producten
        });

      } catch (error) {
        console.error('Error processing shop element:', error.message);
        continue;
      }
    }

  } catch (error) {
    console.error('Error scraping Goudengids shops:', error.message);
  }

  return shops;
}

async function scrapeShopProducts(shopUrl, shopName) {
  const producten = [];

  if (!shopUrl) {
    console.log(`No URL for ${shopName}, skipping product scraping`);
    return producten;
  }

  try {
    console.log(`Scraping products for ${shopName}...`);
    const html = await fetchWithRetry(shopUrl);

    if (!html) {
      console.error(`Failed to fetch shop page for ${shopName}`);
      return producten;
    }

    const $ = cheerio.load(html);
    const productElements = $('.product, [data-product], .item-listing').slice(0, 20);

    for (const element of productElements) {
      try {
        const $product = $(element);

        const naam = $product.find('.product-name, .title, h3').first().text().trim();
        const beschrijving = $product.find('.description, .details, p').first().text().trim();
        const prijsText = $product.find('.price, [data-price], .cost').first().text().trim();
        const prijs = parseFloat(prijsText.replace(/[^\d.,]/g, '').replace(',', '.')) || null;
        const image_url = $product.find('img').attr('src');
        const buy_url = $product.find('a[href*="product"], a[href*="item"]').attr('href');

        if (naam) {
          producten.push({
            naam,
            beschrijving: beschrijving || null,
            prijs,
            image_url: image_url ? new URL(image_url, shopUrl).href : null,
            buy_url: buy_url ? new URL(buy_url, shopUrl).href : null
          });
        }
      } catch (error) {
        console.error('Error processing product:', error.message);
        continue;
      }
    }

    console.log(`Found ${producten.length} products for ${shopName}`);

  } catch (error) {
    console.error(`Error scraping products for ${shopName}:`, error.message);
  }

  return producten;
}

async function scrapeGoudengidsHoreca() {
  console.log('Scraping Goudengids for Enschede horeca...');
  const venues = [];

  try {
    const categories = [
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=restaurant', type: 'restaurant' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=cafe', type: 'cafe' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=bar', type: 'bar' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=horeca', type: 'horeca' }
    ];

    for (const category of categories) {
      console.log(`Scraping ${category.type}...`);
      const html = await fetchWithRetry(category.url);

      if (html) {
        const categoryVenues = await parseVenueResults(html, category.type);
        venues.push(...categoryVenues);
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }

  } catch (error) {
    console.error('Error scraping horeca:', error.message);
  }

  return venues;
}

async function scrapeGoudengidsCultuur() {
  console.log('Scraping Goudengids for Enschede cultuur...');
  const venues = [];

  try {
    const categories = [
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=museum', type: 'museum' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=theater', type: 'theater' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=galerie', type: 'galerie' },
      { url: 'https://www.goudengids.nl/zoeken?q=enschede&type=cultuur', type: 'cultuur' }
    ];

    for (const category of categories) {
      console.log(`Scraping ${category.type}...`);
      const html = await fetchWithRetry(category.url);

      if (html) {
        const categoryVenues = await parseVenueResults(html, category.type);
        venues.push(...categoryVenues);
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }

  } catch (error) {
    console.error('Error scraping cultuur:', error.message);
  }

  return venues;
}

async function parseVenueResults(html, type) {
  const venues = [];
  const $ = cheerio.load(html);
  const venueElements = $('.search-result, .business-listing, [data-business]');

  console.log(`Found ${venueElements.length} potential ${type} venues`);

  for (const element of venueElements) {
    try {
      const $venue = $(element);

      const naam = $venue.find('.business-name, h2, .title').first().text().trim();
      const adres = $venue.find('.address, .location, [data-address]').first().text().trim();
      const openingHours = $venue.find('.opening-hours, .hours, [data-hours]').text().trim();
      const website = $venue.find('a[href*="http"]').attr('href');

      if (naam && adres) {
        console.log(`Found ${type}: ${naam} at ${adres}`);

        const events = await scrapeVenueEvents(website || '', naam);

        venues.push({
          naam,
          adres,
          type,
          opening_hours: openingHours || null,
          website: website || null,
          events
        });
      }
    } catch (error) {
      console.error('Error processing venue:', error.message);
      continue;
    }
  }

  return venues;
}

async function scrapeVenueEvents(venueUrl, venueName) {
  const events = [];

  if (!venueUrl || !venueUrl.startsWith('http')) {
    return events;
  }

  try {
    console.log(`Scraping events for ${venueName}...`);
    const html = await fetchWithRetry(venueUrl);

    if (!html) {
      return events;
    }

    const $ = cheerio.load(html);
    const eventElements = $('.event, [data-event], .agenda-item, .event-listing').slice(0, 10);

    for (const element of eventElements) {
      try {
        const $event = $(element);

        const naam = $event.find('.event-name, .title, h3, h4').first().text().trim();
        const beschrijving = $event.find('.description, .details, p').first().text().trim();
        const datumText = $event.find('.date, [data-date], .datum').first().text().trim();
        const prijsText = $event.find('.price, [data-price], .cost').first().text().trim();
        const prijs = parseFloat(prijsText.replace(/[^\d.,]/g, '').replace(',', '.')) || null;

        if (naam) {
          events.push({
            naam,
            beschrijving: beschrijving || null,
            datum: datumText || null,
            prijs
          });
        }
      } catch (error) {
        console.error('Error processing event:', error.message);
        continue;
      }
    }

    console.log(`Found ${events.length} events for ${venueName}`);

  } catch (error) {
    console.error(`Error scraping events for ${venueName}:`, error.message);
  }

  return events;
}

async function saveShopsToDatabase(shops) {
  const conn = await pool.getConnection();
  try {
    for (const shop of shops) {
      const [result] = await conn.query(
        'INSERT INTO shops (naam, adres, opening_hours, website, categorie) VALUES (?, ?, ?, ?, ?)',
        [shop.naam, shop.adres, shop.opening_hours, shop.website, shop.categorie]
      );

      const producten = (shop.producten || []).slice(0, 20);
      for (const product of producten) {
        await conn.query(
          'INSERT INTO products (shop_id, naam, beschrijving, prijs, image_url, buy_url) VALUES (?, ?, ?, ?, ?, ?)',
          [result.insertId, product.naam, product.beschrijving, product.prijs, product.image_url, product.buy_url]
        );
      }
    }
    console.log(`Saved ${shops.length} shops to database`);
  } catch (error) {
    console.error('Error saving shops:', error.message);
  } finally {
    conn.release();
  }
}

async function saveVenuesToDatabase(venues) {
  const conn = await pool.getConnection();
  try {
    for (const venue of venues) {
      const [result] = await conn.query(
        'INSERT INTO venues (naam, adres, type, opening_hours, website) VALUES (?, ?, ?, ?, ?)',
        [venue.naam, venue.adres, venue.type, venue.opening_hours, venue.website]
      );

      for (const event of venue.events || []) {
        await conn.query(
          'INSERT INTO events (venue_id, naam, beschrijving, datum, prijs) VALUES (?, ?, ?, ?, ?)',
          [result.insertId, event.naam, event.beschrijving, event.datum, event.prijs]
        );
      }
    }
    console.log(`Saved ${venues.length} venues to database`);
  } catch (error) {
    console.error('Error saving venues:', error.message);
  } finally {
    conn.release();
  }
}

async function clearOldData() {
  const conn = await pool.getConnection();
  try {
    await conn.query('DELETE FROM events');
    await conn.query('DELETE FROM products');
    await conn.query('DELETE FROM venues');
    await conn.query('DELETE FROM shops');
    console.log('Old data cleared');
  } catch (error) {
    console.error('Error clearing old data:', error.message);
  } finally {
    conn.release();
  }
}

async function main() {
  try {
    console.log('Starting Enschede scraper at', new Date().toISOString());

    await initDatabase();
    await clearOldData();

    const shops = await scrapeGoudengidsShops();
    const horeca = await scrapeGoudengidsHoreca();
    const cultuur = await scrapeGoudengidsCultuur();
    const venues = [...horeca, ...cultuur];

    await saveShopsToDatabase(shops);
    await saveVenuesToDatabase(venues);

    console.log(`Scraping completed successfully`);
    console.log(`Total: ${shops.length} shops, ${venues.length} venues`);
    process.exit(0);
  } catch (error) {
    console.error('Fatal error:', error);
    process.exit(1);
  }
}

main();
