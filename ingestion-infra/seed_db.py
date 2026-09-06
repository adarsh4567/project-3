"""
seed_db.py — Creates riders/drivers tables and seeds synthetic data
with persona-correlated realistic distributions.
"""

import random
import uuid
from datetime import datetime, timedelta, date

import psycopg2
from psycopg2.extras import execute_values

import os

# ── Connection ────────────────────────────────────────────────────────────────
DB = dict(
    host=os.getenv("DB_HOST", "localhost"),
    port=5432,
    dbname="mydatabase",
    user="myuser",
    password="mysecurepassword",
)

# ── Schema ────────────────────────────────────────────────────────────────────
DDL = """
CREATE TABLE IF NOT EXISTS riders (
    rider_id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                    VARCHAR(100),
    phone                   VARCHAR(15) UNIQUE,
    email                   VARCHAR(100) UNIQUE,
    created_at              TIMESTAMP DEFAULT NOW(),

    avg_accepted_price      DECIMAL(8,2),
    max_accepted_price      DECIMAL(8,2),
    price_sensitivity_score DECIMAL(4,3),

    total_trips_completed   INTEGER DEFAULT 0,
    cancellation_rate       DECIMAL(4,3),
    avg_rating_given        DECIMAL(3,2),
    avg_rating_received     DECIMAL(3,2),

    preferred_time_of_day   VARCHAR(20),
    frequent_zone           VARCHAR(50),
    trips_last_30_days      INTEGER DEFAULT 0,
    trips_last_7_days       INTEGER DEFAULT 0,

    avg_surge_accepted      DECIMAL(4,2),
    max_surge_accepted      DECIMAL(4,2),
    surge_rejection_count   INTEGER DEFAULT 0,

    home_h3_index           VARCHAR(20),
    work_h3_index           VARCHAR(20),
    account_status          VARCHAR(20) DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS drivers (
    driver_id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                    VARCHAR(100),
    phone                   VARCHAR(15) UNIQUE,
    vehicle_type            VARCHAR(20),
    vehicle_number          VARCHAR(20),

    created_at              TIMESTAMP DEFAULT NOW(),
    onboarded_at            DATE,

    acceptance_rate         DECIMAL(4,3),
    avg_accepted_fare       DECIMAL(8,2),
    min_accepted_fare       DECIMAL(8,2),
    rejection_rate          DECIMAL(4,3),

    avg_trips_per_day       DECIMAL(5,2),
    avg_daily_earnings      DECIMAL(10,2),
    preferred_shift         VARCHAR(20),
    active_days_per_week    DECIMAL(3,1),

    total_trips_completed   INTEGER DEFAULT 0,
    cancellation_rate       DECIMAL(4,3),
    avg_rating_received     DECIMAL(3,2),
    avg_rating_given        DECIMAL(3,2),

    preferred_zone_h3       VARCHAR(20),
    home_h3_index           VARCHAR(20),

    avg_surge_accepted      DECIMAL(4,2),
    min_surge_to_move       DECIMAL(4,2),

    account_status          VARCHAR(20) DEFAULT 'active',
    is_online               BOOLEAN DEFAULT FALSE
);
"""

# ── Persona definitions ───────────────────────────────────────────────────────
RIDER_PERSONAS = {
    "budget_commuter":   dict(price_sensitivity=0.9, avg_surge_accepted=1.2, max_surge=1.5,
                              avg_price=60,  max_price=80,  total_trips=(80, 300),
                              cancel_rate=(0.08, 0.18), trips_30=(15, 30)),
    "business_rider":    dict(price_sensitivity=0.3, avg_surge_accepted=2.5, max_surge=3.5,
                              avg_price=200, max_price=500, total_trips=(50, 250),
                              cancel_rate=(0.02, 0.08), trips_30=(10, 25)),
    "occasional_rider":  dict(price_sensitivity=0.6, avg_surge_accepted=1.5, max_surge=2.0,
                              avg_price=100, max_price=200, total_trips=(5, 60),
                              cancel_rate=(0.05, 0.20), trips_30=(1, 8)),
    "frequent_rider":    dict(price_sensitivity=0.5, avg_surge_accepted=1.8, max_surge=2.5,
                              avg_price=120, max_price=250, total_trips=(150, 500),
                              cancel_rate=(0.03, 0.10), trips_30=(20, 40)),
}

DRIVER_PERSONAS = {
    "full_time":    dict(active_days=6, min_accepted_fare=40,  acceptance_rate=0.85,
                         trips_day=(8, 15), shift="morning", surge_move=1.2),
    "part_time":    dict(active_days=3, min_accepted_fare=60,  acceptance_rate=0.70,
                         trips_day=(3, 7),  shift="evening", surge_move=1.4),
    "surge_chaser": dict(active_days=5, min_accepted_fare=80,  acceptance_rate=0.60,
                         trips_day=(4, 10), shift="night",   surge_move=1.5),
}

# H3-like zone indices (resolution 7, Delhi-NCR approximations)
ZONES = [
    "872a1072fffffff", "872a1073fffffff", "872a1070fffffff", "872a100cfffffff",
    "872a100dfffffff", "872a1008fffffff", "872a1009fffffff", "872a1000fffffff",
    "872a1001fffffff", "872a1002fffffff", "872a1003fffffff", "872a1004fffffff",
]

VEHICLE_TYPES  = ["bike", "auto", "cab"]
VEHICLE_PREFIX = ["DL", "UP", "HR", "RJ", "MH"]
TIMES_OF_DAY   = ["morning", "afternoon", "evening", "night"]

FIRST_NAMES = [
    "Aarav","Vivaan","Aditya","Vihaan","Arjun","Sai","Ishaan","Rohan","Kabir","Reyansh",
    "Priya","Ananya","Pooja","Sneha","Divya","Kavya","Meera","Nisha","Riya","Sanya",
    "Rahul","Vikram","Suresh","Manish","Rajesh","Amit","Nikhil","Deepak","Ankur","Kunal",
    "Sunita","Rekha","Geeta","Lalita","Savita","Kavita","Nandini","Pallavi","Shweta","Isha",
    "Harsh","Dhruv","Yash","Karan","Dev","Aman","Siddharth","Varun","Akash","Tarun",
]
LAST_NAMES = [
    "Sharma","Verma","Gupta","Patel","Singh","Kumar","Joshi","Mehta","Nair","Reddy",
    "Yadav","Malhotra","Kapoor","Bose","Das","Pandey","Chauhan","Saxena","Agarwal","Shah",
]

used_phones: set = set()
used_emails: set = set()


def rnd(a, b, decimals=2):
    return round(random.uniform(a, b), decimals)


def clamp(val, lo, hi):
    return max(lo, min(hi, val))


def gen_phone():
    while True:
        p = f"9{random.randint(100000000, 999999999)}"
        if p not in used_phones:
            used_phones.add(p)
            return p


def gen_email(name):
    domains = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com"]
    base  = name.lower().replace(" ", ".") + str(random.randint(1, 9999))
    email = f"{base}@{random.choice(domains)}"
    if email in used_emails:
        email = f"{base}{random.randint(1, 99)}@{random.choice(domains)}"
    used_emails.add(email)
    return email


def gen_name():
    return f"{random.choice(FIRST_NAMES)} {random.choice(LAST_NAMES)}"


def gen_vehicle_number():
    state  = random.choice(VEHICLE_PREFIX)
    dist   = random.randint(10, 99)
    series = "".join(random.choices("ABCDEFGHJKLMNPQRSTUVWXY", k=2))
    num    = random.randint(1000, 9999)
    return f"{state}{dist}{series}{num}"


def noise(val, pct=0.12):
    return val * (1 + random.gauss(0, pct))


# ── Rider generation ──────────────────────────────────────────────────────────
def gen_rider(idx):
    persona_name = random.choices(
        list(RIDER_PERSONAS.keys()),
        weights=[35, 15, 25, 25],
        k=1
    )[0]
    p = RIDER_PERSONAS[persona_name]

    total_trips = random.randint(*p["total_trips"])
    trips_30    = random.randint(*p["trips_30"])
    trips_7     = max(0, int(trips_30 * rnd(0.2, 0.35)))
    cancel_rate = clamp(rnd(*p["cancel_rate"], 3), 0.0, 0.99)

    avg_price   = clamp(round(noise(p["avg_price"]), 2), 30.0, 600.0)
    max_price   = clamp(round(noise(p["max_price"]) * 1.3, 2), avg_price, 1000.0)

    avg_surge   = clamp(round(noise(p["avg_surge_accepted"]), 2), 1.0, 4.0)
    max_surge   = clamp(round(noise(p["max_surge"]) * 1.1, 2), avg_surge, 5.0)
    surge_rej   = int(total_trips * rnd(0.0, 0.15))

    sensitivity = clamp(round(noise(p["price_sensitivity"], 0.08), 3), 0.0, 1.0)

    name    = gen_name()
    created = datetime.now() - timedelta(days=random.randint(30, 730))

    return (
        str(uuid.uuid4()),
        name,
        gen_phone(),
        gen_email(name),
        created,
        round(avg_price, 2),
        round(max_price, 2),
        round(sensitivity, 3),
        total_trips,
        round(cancel_rate, 3),
        round(rnd(3.5, 5.0), 2),
        round(rnd(3.2, 5.0), 2),
        random.choice(TIMES_OF_DAY),
        random.choice(ZONES),
        trips_30,
        trips_7,
        round(avg_surge, 2),
        round(max_surge, 2),
        surge_rej,
        random.choice(ZONES),
        random.choice(ZONES),
        "active",
    )


# ── Driver generation ─────────────────────────────────────────────────────────
def gen_driver(idx):
    persona_name = random.choices(
        list(DRIVER_PERSONAS.keys()),
        weights=[45, 35, 20],
        k=1
    )[0]
    p = DRIVER_PERSONAS[persona_name]

    active_days     = clamp(round(noise(p["active_days"], 0.10), 1), 1.0, 7.0)
    acceptance_rate = clamp(round(noise(p["acceptance_rate"], 0.08), 3), 0.3, 1.0)
    rejection_rate  = clamp(round(1 - acceptance_rate + rnd(-0.05, 0.05), 3), 0.0, 1.0)

    min_fare        = clamp(round(noise(p["min_accepted_fare"]), 2), 20.0, 200.0)
    avg_fare        = clamp(round(min_fare * rnd(1.3, 2.2), 2), min_fare, 600.0)
    avg_trips_day   = clamp(round(rnd(*p["trips_day"]), 2), 1.0, 20.0)
    avg_daily_earn  = clamp(round(avg_trips_day * avg_fare * rnd(0.7, 0.9), 2), 100.0, 5000.0)

    total_trips     = int(avg_trips_day * active_days * random.randint(60, 400))
    cancel_rate     = clamp(round(rnd(0.01, 0.10), 3), 0.0, 0.99)
    surge_move      = clamp(round(noise(p["surge_move"]), 2), 1.0, 3.0)
    avg_surge       = clamp(round(surge_move * rnd(0.9, 1.3), 2), 1.0, 4.0)

    vehicle         = random.choice(VEHICLE_TYPES)
    onboarded       = date.today() - timedelta(days=random.randint(60, 1200))
    name            = gen_name()

    return (
        str(uuid.uuid4()),
        name,
        gen_phone(),
        vehicle,
        gen_vehicle_number(),
        datetime.now() - timedelta(days=random.randint(60, 1200)),
        onboarded,
        round(acceptance_rate, 3),
        round(avg_fare, 2),
        round(min_fare, 2),
        round(rejection_rate, 3),
        round(avg_trips_day, 2),
        round(avg_daily_earn, 2),
        p["shift"],
        round(active_days, 1),
        total_trips,
        round(cancel_rate, 3),
        round(rnd(3.5, 5.0), 2),
        round(rnd(3.5, 5.0), 2),
        random.choice(ZONES),
        random.choice(ZONES),
        round(avg_surge, 2),
        round(surge_move, 2),
        "active",
        random.random() < 0.30,
    )


# ── Main ──────────────────────────────────────────────────────────────────────
def main():
    random.seed(42)

    conn = psycopg2.connect(**DB)
    cur  = conn.cursor()

    print("📦  Creating tables...")
    cur.execute(DDL)
    conn.commit()

    # Riders
    N_RIDERS = 500
    print(f"🚶  Generating {N_RIDERS} riders...")
    riders = [gen_rider(i) for i in range(N_RIDERS)]

    rider_cols = """(rider_id, name, phone, email, created_at,
        avg_accepted_price, max_accepted_price, price_sensitivity_score,
        total_trips_completed, cancellation_rate, avg_rating_given, avg_rating_received,
        preferred_time_of_day, frequent_zone, trips_last_30_days, trips_last_7_days,
        avg_surge_accepted, max_surge_accepted, surge_rejection_count,
        home_h3_index, work_h3_index, account_status)"""

    execute_values(
        cur,
        f"INSERT INTO riders {rider_cols} VALUES %s ON CONFLICT DO NOTHING",
        riders,
    )
    conn.commit()
    print(f"   ✅  {N_RIDERS} riders inserted.")

    # Drivers
    random.seed(42)
    _ = [gen_rider(i) for i in range(200)]
    N_DRIVERS = 150
    print(f"🚗  Generating {N_DRIVERS} drivers...")
    drivers = [gen_driver(i) for i in range(N_DRIVERS)]
    
    with open("new_50_driver_ids.txt", "w") as f:
        for d in drivers[100:]:
            f.write(f"{d[0]}\n")

    driver_cols = """(driver_id, name, phone, vehicle_type, vehicle_number, created_at,
        onboarded_at, acceptance_rate, avg_accepted_fare, min_accepted_fare, rejection_rate,
        avg_trips_per_day, avg_daily_earnings, preferred_shift, active_days_per_week,
        total_trips_completed, cancellation_rate, avg_rating_received, avg_rating_given,
        preferred_zone_h3, home_h3_index, avg_surge_accepted, min_surge_to_move,
        account_status, is_online)"""

    execute_values(
        cur,
        f"INSERT INTO drivers {driver_cols} VALUES %s ON CONFLICT DO NOTHING",
        drivers,
    )
    conn.commit()
    print(f"   ✅  {N_DRIVERS} drivers inserted.")

    cur.close()
    conn.close()
    print("\n🎉  Done!")


if __name__ == "__main__":
    main()
