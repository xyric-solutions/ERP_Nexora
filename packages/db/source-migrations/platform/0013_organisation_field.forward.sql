ALTER TABLE tenant ADD COLUMN organisation_field text CHECK (organisation_field IN (
    'it_software_development', 'manufacturing', 'trading', 'retail', 'construction',
    'education', 'healthcare', 'financial_services', 'consulting', 'agriculture', 'ngo_social_welfare'
));

INSERT INTO nexora_schema_migration (module_name, version, name)
VALUES ('platform', 13, 'organisation_field');
