#include "StdAfx.h"
#include "DataFileContents.h"
#include <zSql/SQLite.h>


namespace
{
    // FNV-1a with 64 bits
    class Fingerprint
    {
    public:
        void Add(const void* const data, const size_t size)
        {
            const unsigned char* const bytes = static_cast<const unsigned char*>(data);

            for( size_t i = 0; i < size; ++i )
                m_value = ( m_value ^ bytes[i] ) * 0x100000001b3ull;
        }

        void AddNumber(const uint64_t number)
        {
            Add(&number, sizeof(number));
        }

        std::string ToString() const
        {
            return FormatText("%016llx", static_cast<unsigned long long>(m_value));
        }

    private:
        uint64_t m_value = 0xcbf29ce484222325ull;
    };


    struct DatabaseCloser
    {
        void operator()(sqlite3* const db) const { sqlite3_close(db); }
    };

    struct StatementFinalizer
    {
        void operator()(sqlite3_stmt* const statement) const { sqlite3_finalize(statement); }
    };

    using Database = std::unique_ptr<sqlite3, DatabaseCloser>;
    using Statement = std::unique_ptr<sqlite3_stmt, StatementFinalizer>;


    class DatabaseReader
    {
    public:
        DatabaseReader(const std::string& file_path)
            :   m_filePath(file_path)
        {
            sqlite3* db = nullptr;
            const int result = sqlite3_open_v2(file_path.c_str(), &db, SQLITE_OPEN_READONLY, nullptr);

            // (there is an object also when the file could not be opened)
            m_db.reset(db);

            if( result != SQLITE_OK )
                ThrowError();
        }

        // calls the function with the statement for each row
        template<typename CF>
        void ForEachRow(const std::string& sql, CF callback_function)
        {
            sqlite3_stmt* new_statement = nullptr;

            if( sqlite3_prepare_v2(m_db.get(), sql.c_str(), -1, &new_statement, nullptr) != SQLITE_OK )
                ThrowError();

            const Statement statement(new_statement);

            while( true )
            {
                const int result = sqlite3_step(statement.get());

                if( result == SQLITE_DONE )
                    return;

                if( result != SQLITE_ROW )
                    ThrowError();

                callback_function(statement.get());
            }
        }

    private:
        [[noreturn]] void ThrowError()
        {
            throw CSProException("The data file '%s' could not be read: %s", m_filePath.c_str(), sqlite3_errmsg(m_db.get()));
        }

    private:
        const std::string& m_filePath;
        Database m_db;
    };


    std::string GetText(sqlite3_stmt* const statement, const int column)
    {
        const unsigned char* const text = sqlite3_column_text(statement, column);
        return ( text != nullptr ) ? std::string(reinterpret_cast<const char*>(text)) : std::string();
    }


    void AddRow(Fingerprint& fingerprint, sqlite3_stmt* const statement)
    {
        const int columns = sqlite3_column_count(statement);

        for( int column = 0; column < columns; ++column )
        {
            const int type = sqlite3_column_type(statement, column);
            fingerprint.AddNumber(static_cast<uint64_t>(type));

            if( type == SQLITE_INTEGER )
            {
                fingerprint.AddNumber(static_cast<uint64_t>(sqlite3_column_int64(statement, column)));
            }

            else if( type == SQLITE_FLOAT )
            {
                const double number = sqlite3_column_double(statement, column);
                fingerprint.Add(&number, sizeof(number));
            }

            else if( type != SQLITE_NULL )
            {
                // a text (in UTF-8) or a blob: the size is only right once the content has been asked for
                const void* const content = ( type == SQLITE_TEXT ) ? static_cast<const void*>(sqlite3_column_text(statement, column)) :
                                                                      sqlite3_column_blob(statement, column);
                const size_t size = static_cast<size_t>(sqlite3_column_bytes(statement, column));

                fingerprint.AddNumber(size);
                fingerprint.Add(content, size);
            }
        }
    }
}


std::string DataFileContents::GetFingerprint(const std::string& file_path)
{
    if( !PortableFunctions::FileIsRegular(file_path) )
        throw CSProException("The file '%s' does not exist.", file_path.c_str());

    DatabaseReader reader(file_path);
    std::vector<std::string> table_names;

    reader.ForEachRow("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' "
                      "AND lower(name) <> 'meta' ORDER BY name",
                      [&](sqlite3_stmt* const statement) { table_names.emplace_back(GetText(statement, 0)); });

    Fingerprint fingerprint;

    for( const std::string& table_name : table_names )
    {
        std::string quoted_table_name = table_name;
        SO::Replace(quoted_table_name, "\"", "\"\"");

        bool has_rows = false;

        // (in the order of the table itself, which does not depend on what SQLite knows about its indexes)
        reader.ForEachRow("SELECT * FROM \"" + quoted_table_name + "\" NOT INDEXED",
            [&](sqlite3_stmt* const statement)
            {
                if( !has_rows )
                {
                    has_rows = true;
                    fingerprint.AddNumber(table_name.length());
                    fingerprint.Add(table_name.data(), table_name.length());
                }

                AddRow(fingerprint, statement);
            });
    }

    return fingerprint.ToString();
}
