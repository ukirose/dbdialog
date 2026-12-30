-- The bookings of a venue: columns named like words of SQL, and tables with partitions
CREATE TABLE rooms (
  id   INT UNSIGNED PRIMARY KEY, -- the number on the door
  name VARCHAR(50) NOT NULL,     -- what people call it
  time TIME);

CREATE TABLE bookings (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  room_id    INT UNSIGNED NOT NULL,
  date       DATE NOT NULL COMMENT 'First day',
  day        TINYINT NOT NULL DEFAULT 1 COMMENT 'How many days',
  end        DATE AS (date + INTERVAL day DAY) STORED COMMENT 'Out by this day',
  `interval` INT NOT NULL DEFAULT 7 COMMENT 'Days to the next one of a series',
  next_date  DATE AS (bookings.date + INTERVAL `interval` DAY) VIRTUAL,
  month      TINYINT AS (EXTRACT(MONTH FROM date)) STORED,
  booked_at  DATETIME NOT NULL,
  lead_time  INT AS (TIMESTAMPDIFF(DAY, CAST(booked_at AS DATE), date)) VIRTUAL,
  -- One day before, unless told otherwise.
  remind_on  DATE DEFAULT (date - INTERVAL 1 DAY),
  PRIMARY KEY (id),
  KEY (room_id, date),
  FOREIGN KEY (room_id) REFERENCES rooms (id),
  CHECK (date >= DATE '2020-01-01'),
  CHECK (CASE WHEN day > 1 THEN end ELSE CONVERT(booked_at, DATE) END IS NOT NULL)
);

CREATE TABLE visits (
  id   BIGINT UNSIGNED NOT NULL,
  year SMALLINT NOT NULL,
  day  DATE NOT NULL,
  PRIMARY KEY (id, year)
) PARTITION BY RANGE (year) (
  PARTITION year VALUES LESS THAN (2026),
  PARTITION later VALUES LESS THAN MAXVALUE
);

-- As mysqldump writes it.
CREATE TABLE `logs` (
  `day` date NOT NULL,
  `hour` tinyint NOT NULL,
  `message` text
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
/*!50100 PARTITION BY RANGE (to_days(`day`))
SUBPARTITION BY HASH (`hour`)
SUBPARTITIONS 2
(PARTITION day VALUES LESS THAN (739982) ENGINE = InnoDB,
 PARTITION p1 VALUES LESS THAN MAXVALUE ENGINE = InnoDB) */;
