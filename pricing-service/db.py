from abc import abstractmethod, ABC
import redis
import psycopg2
from psycopg2 import pool
from psycopg2.extras import RealDictCursor

class Database(ABC):

    @abstractmethod
    def connect(self,**kwargs):
        pass

    @abstractmethod
    def create(self,**kwargs):
        pass

    @abstractmethod
    def read(self,**kwargs):
        pass

    @abstractmethod
    def update(self,**kwargs):
        pass

    @abstractmethod
    def delete(self,**kwargs):
        pass 

    @abstractmethod
    def disconnect(self):
        pass

    

class KeyValueStore(Database):
    @abstractmethod
    def pipeline_execute(self, commands: list):
        pass


class GeoStore(ABC):
    """Interface for spatial/geo queries. Separate from KeyValueStore (ISP)."""

    @abstractmethod
    def geosearch(
        self,
        key: str,
        longitude: float,
        latitude: float,
        radius: float,
        unit: str = "m",
        sort: str = "ASC",
        count: int = 1,
        with_coord: bool = False,
        with_dist: bool = False,
    ) -> list:
        """Return members within `radius` of (longitude, latitude)."""
        pass


class RelationalDatabase(Database):
    @abstractmethod
    def execute_transaction(self, queries: list):
        pass



class RedisClient(KeyValueStore, GeoStore):
    def __init__(self, host: str, port: int):
        self.host = host
        self.port = port
        self.conn = None

    def connect(self):
        pool = redis.ConnectionPool(host=self.host, port=self.port, decode_responses=True)
        self.conn = redis.Redis(connection_pool=pool)

    def disconnect(self):
        if self.conn:
            self.conn.close()

    def create(self,key:str,value:dict):
        self.conn.hset(key, mapping=value) 

    def read(self, key: str):
        return self.conn.hgetall(key)        

    def pipeline_execute(self, commands: list):
        pipe = self.conn.pipeline()
        for cmd, key in commands:
            if cmd.upper() == 'HGETALL':
                pipe.hgetall(key)
            elif cmd.upper() == 'PFCOUNT':
                pipe.pfcount(key)
            elif cmd.upper() == 'GET':
                pipe.get(key)
            else:
                raise ValueError(f"Unsupported command: {cmd}")
                
        return pipe.execute()

    def update(self, key: str, value: dict):
        self.conn.hset(key, mapping=value)

    def delete(self, key: str):
        self.conn.delete(key)

    def geosearch(
        self,
        key: str,
        longitude: float,
        latitude: float,
        radius: float,
        unit: str = "m",
        sort: str = "ASC",
        count: int = 1,
        with_coord: bool = False,
        with_dist: bool = False,
    ) -> list:
        return self.conn.geosearch(
            key,
            longitude=longitude,
            latitude=latitude,
            radius=radius,
            unit=unit,
            sort=sort,
            count=count,
            withcoord=with_coord,
            withdist=with_dist,
        )


class PostgresClient(RelationalDatabase):
    def __init__(self, host: str, port: int, user: str, password: str, database: str):
        self.host = host
        self.port = port
        self.user = user
        self.password = password
        self.database = database
        self.pool = None

    def connect(self):
        self.pool = psycopg2.pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=20,
            host=self.host,
            port=self.port,
            user=self.user,
            password=self.password,
            database=self.database
        )

    def disconnect(self):
        if self.pool:
            self.pool.closeall()

    def create(self, query: str, params: tuple = None) -> int:
        if not self.pool:
            raise Exception("Database not connected. Call connect() first.")
        conn = self.pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute(query, params)
                affected_rows = cur.rowcount
            conn.commit()
            return affected_rows
        except Exception as e:
            conn.rollback()
            raise e
        finally:
            self.pool.putconn(conn)

    def read(self, query: str, params: tuple = None) -> list[dict]:
        if not self.pool:
            raise Exception("Database not connected. Call connect() first.")
        conn = self.pool.getconn()
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(query, params)
                return cur.fetchall()
        finally:
            self.pool.putconn(conn)

    def update(self, query: str, params: tuple = None) -> int:
        if not self.pool:
            raise Exception("Database not connected. Call connect() first.")
        conn = self.pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute(query, params)
                affected_rows = cur.rowcount
            conn.commit()
            return affected_rows
        except Exception as e:
            conn.rollback()
            raise e
        finally:
            self.pool.putconn(conn)

    def delete(self, query: str, params: tuple = None) -> int:
        if not self.pool:
            raise Exception("Database not connected. Call connect() first.")
        conn = self.pool.getconn()
        try:
            with conn.cursor() as cur:
                cur.execute(query, params)
                affected_rows = cur.rowcount
            conn.commit()
            return affected_rows
        except Exception as e:
            conn.rollback()
            raise e
        finally:
            self.pool.putconn(conn)

    def execute_transaction(self, queries: list):
        if not self.pool:
            raise Exception("Database not connected. Call connect() first.")
        conn = self.pool.getconn()
        try:
            with conn.cursor() as cur:
                for query, params in queries:
                    cur.execute(query, params)
            conn.commit()
        except Exception as e:
            conn.rollback()
            raise e
        finally:
            self.pool.putconn(conn)


